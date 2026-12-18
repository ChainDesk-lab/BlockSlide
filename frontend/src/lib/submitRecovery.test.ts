import { describe, expect, it, beforeEach, vi } from "vitest";
import { BaseError, ContractFunctionRevertedError, encodeErrorResult } from "viem";
import {
  STALE_PENDING_MS,
  clearPending,
  errorCodeFor,
  isNothingToClaim,
  loadPending,
  savePending,
  settle,
  verdictFor,
  waitForReceiptCapped,
  replacedByOtherTab,
  unsaveableIssue,
  unsaveableKeyForRevert,
  type PendingTx,
} from "./submitRecovery";
import { GAME2048_ABI } from "./abi";
import { DAILY_REWARD_V8_ABI } from "./rewardsV8";

// NothingToClaim() is the claim contract error (selector 0x969bf728 on the live proxy); declared here so it can be encoded.
const ALL_ABI = [
  ...GAME2048_ABI,
  ...DAILY_REWARD_V8_ABI,
  { type: "error", name: "NothingToClaim", inputs: [] },
] as const;

const ADDR = "0x00000000000000000000000000000000000000aa" as const;
const HASH = ("0x" + "ab".repeat(32)) as `0x${string}`;
const submitPending: PendingTx = { kind: "submit", hash: HASH, sentAt: 0, fromBlock: "100", score: "1404", highestTile: 128 };
const claimPending: PendingTx = { kind: "claim", hash: HASH, sentAt: 0, fromBlock: null };

/** A revert the way viem surfaces it: a BaseError wrapping a decoded custom error. */
function revertWith(errorName: "NoActiveSession" | "NothingToClaim"): Error {
  const data = encodeErrorResult({ abi: ALL_ABI, errorName } as never);
  const inner = new ContractFunctionRevertedError({ abi: ALL_ABI as never, data, functionName: "submitScore" } as never);
  return new BaseError("execution reverted", { cause: inner } as never);
}

type FakeOpts = {
  receipt?: "success" | "reverted" | "throw";
  logs?: Array<{ score: bigint; highestTile: number }>;
  session?: boolean | "throw";
  replay?: Error | null;
};

function fakeClient(o: FakeOpts = {}) {
  return {
    getTransactionReceipt: vi.fn(async () => {
      if (o.receipt === "throw" || o.receipt === undefined) throw new Error("not found");
      return { status: o.receipt };
    }),
    getContractEvents: vi.fn(async () => {
      if (!o.logs) return [];
      return o.logs.map((l) => ({ args: { score: l.score, highestTile: l.highestTile } }));
    }),
    readContract: vi.fn(async () => {
      if (o.session === "throw" || o.session === undefined) throw new Error("rpc down");
      return { active: o.session };
    }),
    getTransaction: vi.fn(async () => ({ from: ADDR, to: ADDR, input: "0x", value: 0n, blockNumber: 50n })),
    call: vi.fn(async () => {
      if (o.replay) throw o.replay;
      return { data: "0x" };
    }),
  } as unknown as Parameters<typeof settle>[0] & { [k: string]: ReturnType<typeof vi.fn> };
}

describe("verdictFor", () => {
  it("is saved when the receipt succeeded", () => {
    expect(verdictFor({ receipt: "success", scoreLogged: false, sessionActive: true }, 0)).toEqual({ verdict: "saved" });
  });
  it("is saved when the score is in the log, even with no receipt (RPC lagging)", () => {
    expect(verdictFor({ receipt: "missing", scoreLogged: true, sessionActive: false }, 0)).toEqual({ verdict: "saved" });
  });
  it("is reverted when the receipt reverted and nothing was logged", () => {
    expect(verdictFor({ receipt: "reverted", scoreLogged: false, sessionActive: true }, 0).verdict).toBe("reverted");
  });
  it("stays unconfirmed for a recent send with no proof: never a failure yet", () => {
    expect(verdictFor({ receipt: "missing", scoreLogged: false, sessionActive: true }, 1_000).verdict).toBe("unconfirmed");
  });
  it("after the stale window, with the session still open, the send was dropped and a resend is allowed", () => {
    expect(verdictFor({ receipt: "missing", scoreLogged: false, sessionActive: true }, STALE_PENDING_MS + 1).verdict).toBe("not_saved_open");
  });
  it("after the stale window, with the session closed and no proof, a resend is not allowed", () => {
    expect(verdictFor({ receipt: "missing", scoreLogged: false, sessionActive: false }, STALE_PENDING_MS + 1).verdict).toBe("not_saved_closed");
  });
  it("a failed session read after the stale window is treated as open, so the player isn't locked out", () => {
    expect(verdictFor({ receipt: "missing", scoreLogged: false, sessionActive: null }, STALE_PENDING_MS + 1).verdict).toBe("not_saved_open");
  });
});

describe("settle", () => {
  it("trusts a success the caller already has, without reading the chain again", async () => {
    const c = fakeClient();
    expect(await settle(c, ADDR, submitPending, "success", 0)).toEqual({ verdict: "saved" });
    expect(c.getTransactionReceipt).not.toHaveBeenCalled();
  });

  it("finds a score that landed when the first receipt wait failed (the orphaned-tx case)", async () => {
    const c = fakeClient({ receipt: "throw", logs: [{ score: 1404n, highestTile: 128 }], session: false });
    expect(await settle(c, ADDR, submitPending, null, 5_000)).toEqual({ verdict: "saved" });
  });

  it("does not count a different score as saved", async () => {
    const c = fakeClient({ receipt: "throw", logs: [{ score: 999n, highestTile: 128 }], session: true });
    expect((await settle(c, ADDR, submitPending, null, 5_000)).verdict).toBe("unconfirmed");
  });

  it("reports a revert with the reason from replaying the transaction", async () => {
    const c = fakeClient({ receipt: "reverted", replay: revertWith("NoActiveSession") });
    expect(await settle(c, ADDR, submitPending, "reverted", 0)).toEqual({ verdict: "reverted", reason: "NoActiveSession" });
  });

  it("a claim that reverted because nothing was left to claim is recognised for the double-tap case", async () => {
    const c = fakeClient({ receipt: "reverted", replay: revertWith("NothingToClaim") });
    const s = await settle(c, ADDR, claimPending, "reverted", 0);
    expect(s).toEqual({ verdict: "reverted", reason: "NothingToClaim" });
  });
});

describe("isNothingToClaim", () => {
  it("matches the decoded custom error", () => {
    expect(isNothingToClaim(revertWith("NothingToClaim"))).toBe(true);
  });
  it("matches the name when only the message survives", () => {
    expect(isNothingToClaim(new Error("execution reverted: NothingToClaim()"))).toBe(true);
  });
  it("does not match other reverts", () => {
    expect(isNothingToClaim(revertWith("NoActiveSession"))).toBe(false);
    expect(isNothingToClaim(new Error("network down"))).toBe(false);
  });
});

describe("errorCodeFor", () => {
  it("uses the stage and the revert name when there is one", () => {
    expect(errorCodeFor("send", revertWith("NoActiveSession"))).toBe("SND-NOACTIVESESSION");
  });
  it("uses the stage and the failure kind when there is no revert", () => {
    const timeout = Object.assign(new Error("Timed out while waiting for transaction"), { name: "WaitForTransactionReceiptTimeoutError" });
    expect(errorCodeFor("receipt", timeout)).toBe("RCP-RECEIPT_TIMEOUT");
  });
  it("is always a short code in the shape the endpoint accepts", () => {
    expect(errorCodeFor("claim", new Error("x"))).toMatch(/^[A-Z]{3}-[A-Z0-9_]+$/);
  });
});

describe("waitForReceiptCapped", () => {
  it("returns the status when the receipt arrives", async () => {
    expect(await waitForReceiptCapped({ waitForTransactionReceipt: async () => ({ status: "success" }) }, HASH, 1000)).toBe("success");
    expect(await waitForReceiptCapped({ waitForTransactionReceipt: async () => ({ status: "reverted" }) }, HASH, 1000)).toBe("reverted");
  });
  it("returns null on timeout or RPC error instead of throwing", async () => {
    expect(await waitForReceiptCapped({ waitForTransactionReceipt: async () => { throw new Error("timeout"); } }, HASH, 1000)).toBeNull();
  });
});

describe("pending record storage", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  it("keeps submit and claim records apart, per wallet", () => {
    savePending(ADDR, submitPending);
    savePending(ADDR, claimPending);
    expect(loadPending("submit", ADDR)?.hash).toBe(HASH);
    expect(loadPending("claim", ADDR)?.kind).toBe("claim");
    expect(loadPending("submit", "0x00000000000000000000000000000000000000bb")).toBeNull();
  });

  it("clears only the requested kind", () => {
    savePending(ADDR, submitPending);
    savePending(ADDR, claimPending);
    clearPending("submit", ADDR);
    expect(loadPending("submit", ADDR)).toBeNull();
    expect(loadPending("claim", ADDR)).not.toBeNull();
  });

  it("ignores a corrupt record rather than throwing", () => {
    store.set(`blockslide_pending_submit_${ADDR.toLowerCase()}`, "{not json");
    expect(loadPending("submit", ADDR)).toBeNull();
  });
});

describe("unsaveable runs", () => {
  it("gives a plain reason, a code, and New game (never Retry)", () => {
    const i = unsaveableIssue("SESSION_EXPIRED");
    expect(i.title).toContain("Games must be saved within 2 hours");
    expect(i.code).toBe("GAME-SESSION_EXPIRED");
    expect(i.action).toBe("new_game");
    expect(i.pending).toBe(false);
  });
  it("maps the contract reverts that mean the run is over", () => {
    expect(unsaveableKeyForRevert("SessionExpired")).toBe("SESSION_EXPIRED");
    expect(unsaveableKeyForRevert("NoActiveSession")).toBe("NO_ACTIVE_SESSION");
    expect(unsaveableKeyForRevert("InvalidSeed")).toBe("INVALID_SEED");
    expect(unsaveableKeyForRevert("InvalidMoveCount")).toBeNull();
  });
  it("a newer game from another tab replaces this one; this tab's own start never does", () => {
    const own = { at: 1000, tab: "a" };
    expect(replacedByOtherTab(own, { address: ADDR, at: 2000, tab: "b" }, ADDR)).toBe(true);
    expect(replacedByOtherTab(own, { address: ADDR, at: 500, tab: "b" }, ADDR)).toBe(false);
    expect(replacedByOtherTab(own, { address: ADDR, at: 2000, tab: "a" }, ADDR)).toBe(false);
    expect(replacedByOtherTab(own, { address: "0x00000000000000000000000000000000000000bb", at: 2000, tab: "b" }, ADDR)).toBe(false);
  });
});
