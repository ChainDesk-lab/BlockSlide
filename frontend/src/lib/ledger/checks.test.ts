/**
 * The ledger's server-side checks with fakes: referral payouts (G$ sent to the payout wallet in the
 * request's transaction, as the admin page checks) and Send G$ withdrawals (sender, recipient, exact amount, recency; pending, counted once).
 */
import { describe, expect, it, vi } from "vitest";
import { encodeAbiParameters } from "viem";
import { GDOLLAR_ADDRESS, TOPICS, addressTopic } from "./config";
import { MATCH_RULE, checkReferralPayouts, referralEntries } from "./referrals";
import { MAX_AGE_S, matchWithdrawal, parseClaim, recordWithdrawal, recheckPending, PENDING_TTL_MS } from "./withdrawals";
import { REFERRAL_CHECKED, REFERRAL_ENTRIES, WITHDRAWALS, WITHDRAWALS_PENDING } from "./store";
import { PAYOUTS_KEY } from "../referrals";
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
  it("counts a G$ transfer to the payout wallet, for the inviter", () => {
    const r = referralEntries(receipt([transfer(OWNER, PAYTO, 26_350n * G)]), req);
    expect(r.result).toBe("counted");
    expect(r.entries).toEqual([["84000000:4", { kind: "referral", player: PLAYER, wei: (26_350n * G).toString(), block: 84_000_000, tx: HASH, to: PAYTO }]]);
  });
  it("counts it whichever wallet sent it, as the admin page does when it marks a request paid", () => {
    expect(referralEntries(receipt([transfer(OTHER, PAYTO, 26_350n * G)]), req).result).toBe("counted");
  });
  it("ignores transfers to another wallet, of another token, from another transaction, or in a failed tx", () => {
    expect(referralEntries(receipt([transfer(OWNER, OTHER, G)]), req).result).toBe("no_transfer");
    expect(referralEntries(receipt([transfer(OWNER, PAYTO, G, 4, OTHER)]), req).result).toBe("no_transfer");
    const elsewhere = { ...(transfer(OWNER, PAYTO, G) as object), transactionHash: `0x${"34".repeat(32)}` };
    expect(referralEntries(receipt([elsewhere]), req).result).toBe("no_transfer");
    expect(referralEntries(receipt([transfer(OWNER, PAYTO, G)], "reverted"), req)).toEqual({ result: "failed", entries: [] });
  });
});

/**
 * Three requests marked paid, as on 3 Dec 2026: 26,350 G$ each, sent to each inviter's own wallet.
 * Public RPCs often answer "receipt not found" for transactions a few days old; the ledger must still
 * count all three (79,050 G$), each once.
 */
describe("checking requests marked paid", () => {
  const TX = (n: number) => `0x${String(n).repeat(64)}` as `0x${string}`;
  const inviter = (n: number) => `0x${"0".repeat(39)}${n}`;
  const payments = [
    { id: "altaf", inviter: inviter(1), tx: TX(1), block: 84_397_227, logIndex: 2, from: OWNER },
    { id: "dilshad", inviter: inviter(2), tx: TX(2), block: 84_397_271, logIndex: 2, from: OWNER },
    // Sent from a wallet that isn't an owner wallet: the admin page accepted it, so the ledger counts it.
    { id: "denji", inviter: inviter(3), tx: TX(3), block: 84_397_304, logIndex: 31, from: OTHER },
  ];
  const AMOUNT = 26_350n * G;
  const request = (p: (typeof payments)[number]) => JSON.stringify({
    id: p.id, inviter: p.inviter, payTo: p.inviter, invitees: [], count: 10, amountG: 26_350, rewardPerReferralG: 2_635,
    status: "paid", createdAt: 0, decidedAt: 1, txHash: p.tx, paidWei: AMOUNT.toString(), snapshot: { joined: 10, played: 10, verified: 10, eligible: 10 },
  });
  const hex = (n: number) => `0x${n.toString(16)}`;
  /** Each payment's G$ Transfer as eth_getLogs returns it, plus another transaction's transfer to the same wallet in the same block. */
  const rawLogs = payments.flatMap((p) => [
    { address: GDOLLAR_ADDRESS, topics: [TOPICS.transfer, addressTopic(p.from), addressTopic(p.inviter)], data: amount(AMOUNT), blockNumber: hex(p.block), logIndex: hex(p.logIndex), transactionHash: p.tx, removed: false },
    { address: GDOLLAR_ADDRESS, topics: [TOPICS.transfer, addressTopic(OTHER), addressTopic(p.inviter)], data: amount(G), blockNumber: hex(p.block), logIndex: hex(p.logIndex + 1), transactionHash: TX(9), removed: false },
  ]);
  /** A fake RPC: `receipts` says which receipts it can find; the transaction and its block's logs are always there unless `down`. */
  function chain(receipts: (hash: string) => boolean, down = { on: false }) {
    return {
      getTransactionReceipt: vi.fn(async ({ hash }: { hash: string }) => {
        const p = payments.find((x) => x.tx === hash)!;
        if (down.on || !receipts(hash)) throw new Error(`Transaction receipt with hash "${hash}" could not be found.`);
        return { status: "success", blockNumber: BigInt(p.block), transactionHash: hash, logs: [{ ...(transfer(p.from, p.inviter, AMOUNT, p.logIndex) as object), transactionHash: hash }] };
      }),
      getTransaction: vi.fn(async ({ hash }: { hash: string }) => {
        if (down.on) throw new Error("RPC unavailable");
        return { blockNumber: BigInt(payments.find((x) => x.tx === hash)!.block) };
      }),
      request: vi.fn(async ({ method, params }: { method: string; params: [{ fromBlock: string; toBlock: string; topics: string[] }] }) => {
        if (method !== "eth_getLogs" || down.on) throw new Error("RPC unavailable");
        const [{ fromBlock, toBlock, topics }] = params;
        return rawLogs.filter((l) => BigInt(l.blockNumber) >= BigInt(fromBlock) && BigInt(l.blockNumber) <= BigInt(toBlock) && l.topics[0] === topics[0]);
      }),
    };
  }
  const totalWei = (r: ReturnType<typeof fakeRedis>) =>
    [...(r.h.get(REFERRAL_ENTRIES)?.values() ?? [])].reduce((n, v) => n + BigInt(JSON.parse(v).wei), 0n);
  const later = () => Date.now() + 60_000;

  it("counts every request marked paid, even when an RPC never finds a receipt", async () => {
    const redis = fakeRedis();
    for (const p of payments) await redis.hSet(PAYOUTS_KEY, p.id, request(p));
    // Altaf's receipt is never found; Dilshad's is found by the second RPC only; denji's by both.
    const rpcA = chain((h) => h === TX(3));
    const rpcB = chain((h) => h !== TX(1));
    const clients = [rpcA, rpcB] as never;

    expect(await checkReferralPayouts(redis as never, clients, later())).toEqual({ checked: 3, added: 3 });
    expect(totalWei(redis)).toBe(3n * AMOUNT); // 79,050 G$
    expect(Object.fromEntries([...redis.h.get(REFERRAL_ENTRIES)!].map(([k, v]) => [k, JSON.parse(v).player]))).toEqual({
      "84397227:2": inviter(1), "84397271:2": inviter(2), "84397304:31": inviter(3),
    });
    // The other transaction's transfer in Altaf's block wasn't counted.
    expect(redis.h.get(REFERRAL_ENTRIES)!.has("84397227:3")).toBe(false);

    // Counted requests aren't read again, and nothing is counted twice.
    rpcA.getTransactionReceipt.mockClear();
    expect(await checkReferralPayouts(redis as never, clients, later())).toEqual({ checked: 0, added: 0 });
    expect(rpcA.getTransactionReceipt).not.toHaveBeenCalled();
    expect(totalWei(redis)).toBe(3n * AMOUNT);
  });

  it("counts a manual one-off marked paid (scripts/manual-referral-payout.ts) for the inviter, like any other", async () => {
    const redis = fakeRedis();
    const p = payments[0];
    const manual = { ...JSON.parse(request(p)), id: "manual-1", rules: "manual-oneoff-2026-12", note: "Approved by Soso: pre-v2 referrals, all joiners" };
    await redis.hSet(PAYOUTS_KEY, manual.id, JSON.stringify(manual));
    expect(await checkReferralPayouts(redis as never, [chain(() => true)] as never, later())).toEqual({ checked: 1, added: 1 });
    const [entry] = [...redis.h.get(REFERRAL_ENTRIES)!.values()].map((v) => JSON.parse(v));
    expect(entry).toMatchObject({ kind: "referral", player: p.inviter, to: p.inviter, wei: AMOUNT.toString(), tx: p.tx });
  });

  it("checks again a request settled under the old owner-wallet rule, or not readable yet", async () => {
    const redis = fakeRedis();
    for (const p of payments) await redis.hSet(PAYOUTS_KEY, p.id, request(p));
    const t0 = 1_800_000_000_000;
    // What the first version recorded for denji's request (sent from a non-owner wallet): final, never re-read.
    await redis.hSet(REFERRAL_CHECKED, "denji", JSON.stringify({ result: "no_owner_transfer", at: t0, tx: TX(3), entries: 0 }));
    const down = { on: true };
    const clients = [chain(() => true, down)] as never;

    // Celo unreachable: nothing counted, every request (denji's included) recorded as not found under the new rule.
    expect(await checkReferralPayouts(redis as never, clients, later(), t0)).toEqual({ checked: 3, added: 0 });
    expect(JSON.parse((await redis.hGet(REFERRAL_CHECKED, "denji"))!)).toMatchObject({ result: "not_found", rule: MATCH_RULE });
    // Within 10 minutes they wait; after that they're read again and counted.
    down.on = false;
    expect(await checkReferralPayouts(redis as never, clients, later(), t0 + 5 * 60_000)).toEqual({ checked: 0, added: 0 });
    expect(await checkReferralPayouts(redis as never, clients, later(), t0 + 11 * 60_000)).toEqual({ checked: 3, added: 3 });
    expect(totalWei(redis)).toBe(3n * AMOUNT);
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
    hSet: async (k: string, f: string, v: string) => (of(k).set(f, v), 1),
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
    s.newKinds = { cursor: s.checkpointBlock + 1 }; // the UBI / daily backfill has caught up
    const entries = [
      { kind: "reward" as const, player: PLAYER, wei: (5n * G).toString(), block: s.genesisBlock + 1, tx: null },
      { kind: "prize" as const, player: PLAYER, wei: (100n * G).toString(), block: s.genesisBlock + 2, tx: null },
    ];
    const cards = playerCards({ state: "ok", feed: buildFeed(s, entries, new Set(), PLAYER) })!;
    expect(cards.earned).toMatchObject({ value: "105", note: "Rewards 5 · Prizes 100 · Referrals 0 · Daily 0" });
    expect(cards.spent.note).toBe("No Shop purchases yet");
    s.headSeen = s.genesisBlock + 1000;
    expect(playerCards({ state: "ok", feed: buildFeed(s, entries, new Set(), PLAYER) })!.earned.note).toMatch(/Still counting past games/);
    expect(playerCards({ state: "unavailable" })!.earned).toMatchObject({ value: "Unavailable", muted: true });
    expect(playerCards({ state: "loading" })).toBeNull();
  });
  it("keeps a row for the UBI contribution", () => {
    const rows = totalsRows(buildFeed(emptyLedger(), [], new Set()));
    expect(rows.map((r) => r.label)).toEqual(["Earned", "Milestone rewards", "Race prizes", "Referral payouts", "Daily rewards", "Campaign payouts", "Campus ambassadors", "Total G$ distributed", "Spent in the Shop", "Withdrawn with Send G$", "UBI contribution (5%)"]);
    expect(rows[10]).toMatchObject({ allTime: "0", season5: "0" });
  });
});
