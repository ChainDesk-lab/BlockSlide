/**
 * The ledger's server-side checks with fakes: referral payouts (owner transfer to the payout wallet)
 * and Send G$ withdrawals (sender, recipient, exact amount, recency; pending, counted once).
 */
import { describe, expect, it, vi } from "vitest";
import { encodeAbiParameters } from "viem";
import { GDOLLAR_ADDRESS, TOPICS, addressTopic } from "./config";
import { referralEntries } from "./referrals";
import { MAX_AGE_S, matchWithdrawal, parseClaim, recordWithdrawal, recheckPending, PENDING_TTL_MS } from "./withdrawals";
import { WITHDRAWALS, WITHDRAWALS_PENDING } from "./store";
import { reportSend } from "./reportSend";
import { formatG, playerCards, totalsRows } from "./display";
import { buildFeed } from "./feed";
import { emptyLedger } from "./state";

const G = 10n ** 18n;
const OWNER = "0x6816e23a509a0c8ba9c5877ca5209574e7e5e112";
const PLAYER = "0x00000000000000000000000000000000000a11ce";
const PAYTO = "0x0000000000000000000000000000000000000b0b";
const OTHER = "0x000000000000000000000000000000000000c0de";
const HASH = `0x${"12".repeat(32)}` as `0x${string}`;
const amount = (v: bigint) => encodeAbiParameters([{ type: "uint256" }], [v]);
const transfer = (from: string, to: string, v: bigint, logIndex = 4, address: string = GDOLLAR_ADDRESS) =>
  ({ address, topics: [TOPICS.transfer, addressTopic(from), addressTopic(to)], data: amount(v), logIndex }) as never;
const receipt = (logs: unknown[], status: "success" | "reverted" = "success") =>
  ({ status, logs, blockNumber: 84_000_000n, transactionHash: HASH }) as never;

describe("referral payouts", () => {
  const req = { inviter: PLAYER, payTo: PAYTO };
  it("counts the owner's G$ transfer to the payout wallet, for the inviter", () => {
    const r = referralEntries(receipt([transfer(OWNER, PAYTO, 26_350n * G)]), req);
    expect(r.result).toBe("counted");
    expect(r.entries).toEqual([["84000000:4", { kind: "referral", player: PLAYER, wei: (26_350n * G).toString(), block: 84_000_000, tx: HASH, to: PAYTO }]]);
  });
  it("ignores transfers not from an owner, to another wallet, of another token, or in a failed tx", () => {
    expect(referralEntries(receipt([transfer(OTHER, PAYTO, G)]), req).result).toBe("no_owner_transfer");
    expect(referralEntries(receipt([transfer(OWNER, OTHER, G)]), req).result).toBe("no_owner_transfer");
    expect(referralEntries(receipt([transfer(OWNER, PAYTO, G, 4, OTHER)]), req).result).toBe("no_owner_transfer");
    expect(referralEntries(receipt([transfer(OWNER, PAYTO, G)], "reverted"), req)).toEqual({ result: "failed", entries: [] });
  });
});

describe("withdrawal claims", () => {
  it("validates the body", () => {
    expect(parseClaim({ txHash: HASH, from: PLAYER, to: PAYTO, amountWei: "5" })).toMatchObject({ amountWei: 5n, from: PLAYER });
    expect(typeof parseClaim({ txHash: "0x12", from: PLAYER, to: PAYTO, amountWei: "5" })).toBe("string");
    expect(typeof parseClaim({ txHash: HASH, from: "nope", to: PAYTO, amountWei: "5" })).toBe("string");
    expect(typeof parseClaim({ txHash: HASH, from: PLAYER, to: PAYTO, amountWei: "0" })).toBe("string");
    expect(typeof parseClaim({ txHash: HASH, from: PLAYER, to: PAYTO, amountWei: 5 })).toBe("string");
  });

  const claim = { txHash: HASH, from: PLAYER, to: PAYTO, amountWei: 10n * G };
  const now = 1_800_000_000;
  it("counts a recent, successful transfer from the player for the exact amount", () => {
    const m = matchWithdrawal(claim, receipt([transfer(PLAYER, PAYTO, 10n * G, 7)]), { from: PLAYER as `0x${string}` }, now - 30, now);
    expect(m).toMatchObject({ ok: true, key: "84000000:7", entry: { kind: "withdrawn", player: PLAYER, to: PAYTO, wei: (10n * G).toString() } });
  });
  it("refuses everything else", () => {
    const ok = [transfer(PLAYER, PAYTO, 10n * G)];
    expect(matchWithdrawal(claim, receipt(ok, "reverted"), { from: PLAYER as `0x${string}` }, now, now)).toEqual({ ok: false, reason: "failed" });
    expect(matchWithdrawal(claim, receipt(ok), { from: OTHER as `0x${string}` }, now, now)).toEqual({ ok: false, reason: "not_sender" });
    expect(matchWithdrawal(claim, receipt([transfer(PLAYER, PAYTO, 9n * G)]), { from: PLAYER as `0x${string}` }, now, now)).toEqual({ ok: false, reason: "no_matching_transfer" });
    expect(matchWithdrawal(claim, receipt([transfer(PLAYER, OTHER, 10n * G)]), { from: PLAYER as `0x${string}` }, now, now)).toEqual({ ok: false, reason: "no_matching_transfer" });
    expect(matchWithdrawal(claim, receipt(ok), { from: PLAYER as `0x${string}` }, now - MAX_AGE_S - 1, now)).toEqual({ ok: false, reason: "too_old" });
  });
});

function fakeRedis() {
  const h = new Map<string, Map<string, string>>();
  const of = (k: string) => h.get(k) ?? (h.set(k, new Map()), h.get(k)!);
  return {
    h,
    hGet: async (k: string, f: string) => of(k).get(f) ?? null,
    hLen: async (k: string) => of(k).size,
    hSetNX: async (k: string, f: string, v: string) => (of(k).has(f) ? false : (of(k).set(f, v), true)),
    hDel: async (k: string, f: string) => Number(of(k).delete(f)),
    hGetAll: async (k: string) => Object.fromEntries(of(k)),
  };
}
function fakeClient(state: { mined: boolean; blockTime: number }) {
  return {
    getTransactionReceipt: vi.fn(async () => {
      if (!state.mined) throw new Error(`Transaction receipt with hash "${HASH}" could not be found.`);
      return receipt([transfer(PLAYER, PAYTO, 10n * G, 3)]);
    }),
    getTransaction: vi.fn(async () => ({ from: PLAYER })),
    getBlock: vi.fn(async () => ({ timestamp: BigInt(state.blockTime) })),
  };
}

describe("recording withdrawals", () => {
  const claim = { txHash: HASH, from: PLAYER, to: PAYTO, amountWei: 10n * G };
  it("keeps an unmined send pending, counts it once mined, and only once", async () => {
    const redis = fakeRedis();
    const chain = { mined: false, blockTime: 0 };
    const clients = [fakeClient(chain)] as never;
    const t0 = 1_800_000_000_000;
    expect(await recordWithdrawal(redis as never, clients, claim, t0)).toEqual({ status: "pending" });
    expect(redis.h.get(WITHDRAWALS_PENDING)?.size).toBe(1);

    chain.mined = true; chain.blockTime = t0 / 1000 + 20;
    expect(await recheckPending(redis as never, clients, Date.now() + 10_000, t0 + 60_000)).toEqual({ checked: 1, counted: 1, dropped: 0 });
    expect(redis.h.get(WITHDRAWALS_PENDING)?.size).toBe(0);
    expect([...redis.h.get(WITHDRAWALS)!.keys()]).toEqual(["84000000:3"]);

    expect(await recordWithdrawal(redis as never, clients, claim, t0 + 90_000)).toEqual({ status: "already_counted", key: "84000000:3" });
    expect(redis.h.get(WITHDRAWALS)?.size).toBe(1);
  });
  it("drops a pending send that never appears", async () => {
    const redis = fakeRedis();
    const clients = [fakeClient({ mined: false, blockTime: 0 })] as never;
    const t0 = 1_800_000_000_000;
    await recordWithdrawal(redis as never, clients, claim, t0);
    expect(await recheckPending(redis as never, clients, Date.now() + 10_000, t0 + PENDING_TTL_MS + 1)).toEqual({ checked: 1, counted: 0, dropped: 1 });
  });
  it("rejects an old transfer reported now", async () => {
    const redis = fakeRedis();
    const t0 = 1_800_000_000_000;
    const clients = [fakeClient({ mined: true, blockTime: t0 / 1000 - MAX_AGE_S - 60 })] as never;
    expect(await recordWithdrawal(redis as never, clients, claim, t0)).toEqual({ status: "rejected", reason: "too_old" });
    expect(redis.h.get(WITHDRAWALS)?.size ?? 0).toBe(0);
  });
});

describe("reporting a send from the app", () => {
  it("posts the hash, wallets and amount, and retries once if the server can't read the chain", async () => {
    const calls: RequestInit[] = [];
    const statuses = [503, 200];
    const f = vi.fn(async (_url: string, init: RequestInit) => { calls.push(init); return { status: statuses.shift() } as Response; });
    expect(await reportSend({ txHash: HASH, from: PLAYER, to: PAYTO, amountWei: 10n * G }, f as never, 1)).toBe(200);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[0].body as string)).toEqual({ txHash: HASH, from: PLAYER, to: PAYTO, amountWei: (10n * G).toString() });
  });
});

describe("display", () => {
  it("formats G$ with two decimals, rounded down", () => {
    expect(formatG(1_234_567n * 10n ** 16n)).toBe("12,345.67");
    expect(formatG(5n * G + 9n * 10n ** 15n)).toBe("5");
    expect(formatG("0")).toBe("0");
  });
  it("shows the earned sources, and says when history is still being read", () => {
    const s = emptyLedger();
    s.headSeen = s.checkpointBlock = s.genesisBlock + 10;
    const entries = [
      { kind: "reward" as const, player: PLAYER, wei: (5n * G).toString(), block: s.genesisBlock + 1, tx: null },
      { kind: "prize" as const, player: PLAYER, wei: (100n * G).toString(), block: s.genesisBlock + 2, tx: null },
    ];
    const cards = playerCards({ state: "ok", feed: buildFeed(s, entries, new Set(), PLAYER) })!;
    expect(cards.earned).toMatchObject({ value: "105", note: "Rewards 5 · Prizes 100 · Referrals 0" });
    expect(cards.spent.note).toBe("No Shop purchases yet");
    s.headSeen = s.genesisBlock + 1000;
    expect(playerCards({ state: "ok", feed: buildFeed(s, entries, new Set(), PLAYER) })!.earned.note).toMatch(/Still counting past games/);
    expect(playerCards({ state: "unavailable" })!.earned).toMatchObject({ value: "Unavailable", muted: true });
    expect(playerCards({ state: "loading" })).toBeNull();
  });
  it("keeps a row for the UBI contribution", () => {
    const rows = totalsRows(buildFeed(emptyLedger(), [], new Set()));
    expect(rows.map((r) => r.label)).toEqual(["Earned", "Milestone rewards", "Race prizes", "Referral payouts", "Spent in the Shop", "Withdrawn with Send G$", "UBI contribution (5%)"]);
    expect(rows[6]).toMatchObject({ allTime: "Not counted yet", muted: true });
  });
});
