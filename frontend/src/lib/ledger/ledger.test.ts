/**
 * The G$ ledger's pure parts: classifying logs, counting each event once, totals, the weekly
 * series, the CSV, the stored-value checks and the API feed. No network, no Redis.
 */
import { describe, expect, it } from "vitest";
import { encodeAbiParameters } from "viem";
import { GAME_ADDRESS, GDOLLAR_ADDRESS, GENESIS_BLOCK, PRIZE_WALLET, SEASON5_START_BLOCK, TOPICS, addressTopic } from "./config";
import { addChainLogs, applyRange, classifyLog, emptyLedger, entryKey, legacyPurchases, type ChainLog, type LedgerEntry } from "./state";
import { byPlayer, ledgerCsv, totals, weekly, weiToG } from "./view";
import { parseLedger } from "./store";
import { allEntries, buildFeed } from "./feed";

const G = 10n ** 18n;
const ALICE = "0x00000000000000000000000000000000000a11ce";
const BOB = "0x0000000000000000000000000000000000000b0b";
const TEAM = "0xcb6f72152db12546b21ef0dd5f614ca532531838";
const NONE = new Set<string>();
const TEAMSET = new Set([TEAM, PRIZE_WALLET.toLowerCase()]);
const u = (...v: bigint[]) => encodeAbiParameters(v.map(() => ({ type: "uint256" })), v);

let li = 0;
const log = (over: Partial<ChainLog> & Pick<ChainLog, "topics" | "data">, block = GENESIS_BLOCK + 10): ChainLog => ({
  address: GAME_ADDRESS, blockNumber: block, logIndex: li++, transactionHash: `0x${"ab".repeat(32)}`, ...over,
});
const reward = (p: string, wei: bigint, block?: number) => log({ topics: [TOPICS.rewardPaid, addressTopic(p)], data: u(3n, wei) }, block);
const shieldV6 = (p: string, wei: bigint, block?: number) => log({ topics: [TOPICS.shieldV6, addressTopic(p)], data: u(1n, wei) }, block);
const boostV6 = (p: string, wei: bigint) => log({ topics: [TOPICS.boostV6, addressTopic(p)], data: u(2n, 1700000000n, wei) });
const undo = (p: string, wei: bigint) => log({ topics: [TOPICS.undo, addressTopic(p)], data: u(3n, wei) });
const cosmetic = (p: string, wei: bigint) => log({ topics: [TOPICS.cosmetic, addressTopic(p), addressTopic("0x01")], data: u(wei) });
const shieldOld = (p: string) => log({ topics: [TOPICS.shieldLegacy, addressTopic(p)], data: u(1n) });
const boostOld = (p: string, mult: bigint) => log({ topics: [TOPICS.boostLegacy, addressTopic(p)], data: u(mult, 1700000000n) });
const prize = (to: string, wei: bigint, from = PRIZE_WALLET, block?: number) =>
  log({ address: GDOLLAR_ADDRESS, topics: [TOPICS.transfer, addressTopic(from), addressTopic(to)], data: u(wei) }, block);

describe("classifyLog", () => {
  it("reads each kind and its amount", () => {
    expect(classifyLog(reward(ALICE, 5n * G), NONE)).toEqual({ kind: "reward", player: ALICE, wei: 5n * G });
    expect(classifyLog(shieldV6(ALICE, 100n * G), NONE)).toMatchObject({ kind: "spent", item: "shield", wei: 100n * G, price: "event" });
    expect(classifyLog(boostV6(ALICE, 300n * G), NONE)).toMatchObject({ kind: "spent", item: "boost", wei: 300n * G });
    expect(classifyLog(undo(ALICE, 150n * G), NONE)).toMatchObject({ kind: "spent", item: "undo", wei: 150n * G });
    expect(classifyLog(cosmetic(ALICE, 40n * G), NONE)).toMatchObject({ kind: "spent", item: "cosmetic", wei: 40n * G });
    expect(classifyLog(prize(BOB, 1000n * G), NONE)).toEqual({ kind: "prize", player: BOB, wei: 1000n * G });
  });
  it("marks pre-V6 purchases for a contract price", () => {
    expect(classifyLog(shieldOld(ALICE), NONE)).toMatchObject({ kind: "spent", wei: null, getter: "shieldPrice" });
    expect(classifyLog(boostOld(ALICE, 2n), NONE)).toMatchObject({ wei: null, getter: "boost2xPrice" });
    expect(classifyLog(boostOld(ALICE, 5n), NONE)).toMatchObject({ wei: null, getter: "boost5xPrice" });
    expect(classifyLog(boostOld(ALICE, 3n), NONE)).toBeNull();
  });
  it("only counts transfers from the prize Safe, and not to team wallets", () => {
    expect(classifyLog(prize(BOB, G, BOB), NONE)).toBeNull();
    expect(classifyLog(prize(TEAM, 2n * G), TEAMSET)).toBeNull();
    expect(classifyLog(prize(PRIZE_WALLET, 2n * G), TEAMSET)).toBeNull();
    expect(classifyLog({ ...prize(BOB, G), address: GAME_ADDRESS }, NONE)).toBeNull();
  });
  it("ignores other events and other contracts", () => {
    expect(classifyLog(log({ topics: [TOPICS.transfer, addressTopic(ALICE)], data: u(1n) }), NONE)).toBeNull();
    expect(classifyLog({ ...reward(ALICE, G), address: BOB }, NONE)).toBeNull();
  });
});

describe("counting each event once", () => {
  it("adds a log once however often its range is read", () => {
    const s = emptyLedger();
    const logs = [reward(ALICE, G), shieldV6(ALICE, 2n * G), prize(BOB, 3n * G)];
    expect(addChainLogs(s, logs, NONE)).toBe(3);
    expect(addChainLogs(s, logs, NONE)).toBe(0);
    expect(addChainLogs(s, [...logs].reverse(), NONE)).toBe(0);
    expect(Object.keys(s.entries)).toHaveLength(3);
    expect(totals(Object.values(s.entries), NONE)).toMatchObject({ earned: 4n * G, spent: 2n * G });
  });
  it("keys by block and log index", () => {
    const l = reward(ALICE, G, 123);
    const s = emptyLedger();
    addChainLogs(s, [l], NONE);
    expect(Object.keys(s.entries)).toEqual([entryKey(123, l.logIndex)]);
  });
  it("won't add a legacy purchase without its price, and uses the price it's given (0 included)", () => {
    const s = emptyLedger();
    const a = shieldOld(ALICE), b = boostOld(ALICE, 5n);
    expect(() => addChainLogs(s, [a], NONE)).toThrow(/no contract price/);
    expect(Object.keys(s.entries)).toHaveLength(0);
    const need = legacyPurchases(s, [a, b], NONE);
    expect(need.map((n) => n.getter)).toEqual(["shieldPrice", "boost5xPrice"]);
    const prices = new Map([[need[0].key, 0n], [need[1].key, 125n * G]]);
    expect(addChainLogs(s, [a, b], NONE, prices)).toBe(2);
    expect(Object.values(s.entries).map((e) => [e.wei, e.price])).toEqual([["0", "contract"], [(125n * G).toString(), "contract"]]);
  });
  it("never moves the checkpoint backwards", () => {
    const s = emptyLedger();
    applyRange(s, [], GENESIS_BLOCK + 100, NONE);
    applyRange(s, [], GENESIS_BLOCK + 50, NONE);
    expect(s.checkpointBlock).toBe(GENESIS_BLOCK + 100);
  });
});

const e = (kind: LedgerEntry["kind"], player: string, g: bigint, block = GENESIS_BLOCK + 10): LedgerEntry => ({ kind, player, wei: (g * G).toString(), block, tx: null });

describe("totals and per-player figures", () => {
  const entries = [
    e("reward", ALICE, 5n), e("prize", ALICE, 100n, SEASON5_START_BLOCK), e("referral", ALICE, 20n, SEASON5_START_BLOCK + 5),
    e("spent", ALICE, 30n, SEASON5_START_BLOCK - 1), e("withdrawn", ALICE, 7n, SEASON5_START_BLOCK + 9),
    e("spent", TEAM, 6150n, SEASON5_START_BLOCK + 1), e("reward", BOB, 1n),
  ];
  it("adds the sources into earned and leaves team wallets out of totals", () => {
    const t = totals(entries, TEAMSET);
    expect(t).toMatchObject({ rewards: 6n * G, prizes: 100n * G, referrals: 20n * G, earned: 126n * G, spent: 30n * G, withdrawn: 7n * G, players: 2 });
  });
  it("starts Season 5 at its first block", () => {
    const s5 = totals(entries, TEAMSET, SEASON5_START_BLOCK);
    expect(s5).toMatchObject({ earned: 120n * G, spent: 0n, withdrawn: 7n * G, players: 1 });
  });
  it("keeps team wallets in per-player figures", () => {
    const p = byPlayer(entries);
    expect(p.get(TEAM)).toMatchObject({ spent: 6150n * G, purchases: 1 });
    expect(p.get(ALICE)).toMatchObject({ earned: 125n * G, purchases: 1, withdrawals: 1 });
  });
  it("weekly series fills empty weeks with zeros and drops team wallets", () => {
    const rows = weekly([e("reward", ALICE, 1n, GENESIS_BLOCK + 10), e("spent", ALICE, 2n, GENESIS_BLOCK + 10 + 21 * 86400), e("spent", TEAM, 99n, GENESIS_BLOCK + 10)], TEAMSET, GENESIS_BLOCK + 10 + 21 * 86400);
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows[0]).toMatchObject({ earned: G, spent: 0n });
    expect(rows.slice(1, -1).every((r) => r.earned === 0n && r.spent === 0n)).toBe(true);
    expect(rows[rows.length - 1].spent).toBe(2n * G);
  });
});

describe("CSV", () => {
  it("is exact, has the reserved UBI column, and defuses formula usernames", () => {
    expect(weiToG(1234567890000000000000n)).toBe("1234.56789");
    expect(weiToG(0n)).toBe("0");
    const p = byPlayer([e("reward", ALICE, 5n), e("spent", ALICE, 2n)]).get(ALICE)!;
    const csv = ledgerCsv([{ ...p, address: ALICE, username: "=HYPERLINK(\"x\")", team: false }]);
    const [head, row] = csv.trim().split("\n");
    expect(head.split(",")).toContain("ubi_contribution_g");
    expect(head.split(",")).toContain("earned_daily_g");
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
    // earned total, rewards, prizes, referrals, daily, spent, withdrawn, ubi, purchases
    expect(row.split(",").slice(3, 12)).toEqual(["5", "5", "0", "0", "0", "2", "0", "0", "1"]);
  });
});

describe("stored ledger", () => {
  it("accepts a good value and refuses garbled or other-version ones", () => {
    expect(parseLedger(JSON.stringify(emptyLedger())).status).toBe("ok");
    expect(parseLedger("{").status).toBe("malformed");
    expect(parseLedger(JSON.stringify({ ...emptyLedger(), version: 2 })).status).toBe("unsupported_version");
    expect(parseLedger(JSON.stringify({ ...emptyLedger(), genesisBlock: 1 })).status).toBe("malformed");
    expect(parseLedger(JSON.stringify({ ...emptyLedger(), entries: [] })).status).toBe("malformed");
  });
});

describe("API feed", () => {
  it("merges the three sources, keeping same-key entries from different sources", () => {
    const s = emptyLedger();
    s.entries["10:1"] = e("reward", ALICE, 1n);
    const merged = allEntries(s, [["10:1", e("referral", ALICE, 2n)]], [["10:1", e("withdrawn", ALICE, 3n)], ["11:0", e("spent", ALICE, 9n)]]);
    expect(merged.map((x) => x.kind).sort()).toEqual(["referral", "reward", "withdrawn"]);
  });
  it("reports progress, completeness, and player figures (UBI and daily included)", () => {
    const s = emptyLedger();
    s.headSeen = GENESIS_BLOCK + 999;
    s.checkpointBlock = GENESIS_BLOCK + 499;
    const entries = [e("reward", ALICE, 5n), e("withdrawn", ALICE, 1n)];
    const f = buildFeed(s, entries, TEAMSET, ALICE.toUpperCase().replace("0X", "0x"));
    expect(f.complete).toBe(false);
    expect(f.progress).toBeCloseTo(0.5, 5);
    expect(f.ubi).toBe("0");
    expect(f.player).toMatchObject({ address: ALICE, earned: (5n * G).toString(), withdrawn: G.toString(), team: false, ubi: "0", daily: "0" });
    s.checkpointBlock = s.headSeen;
    expect(buildFeed(s, entries, TEAMSET).complete).toBe(false); // UBI/daily backfill not started yet
    s.newKinds = { cursor: s.checkpointBlock + 1 };
    expect(buildFeed(s, entries, TEAMSET).complete).toBe(true);
  });
});

describe("UBI contribution and daily rewards (events added after the first scan)", () => {
  const word = (n: bigint) => encodeAbiParameters([{ type: "uint256" }], [n]);
  const addrTopic = (a: string) => addressTopic(a);
  const log = (topics: string[], data: string, block = GENESIS_BLOCK + 5): ChainLog => ({
    address: GAME_ADDRESS, topics, data, blockNumber: block, logIndex: 0, transactionHash: "0x" + "ab".repeat(32),
  });

  it("counts the contribution word of UbiContribution, for the buyer", () => {
    // [itemId, quantity, amountPaid, contribution]: 5% of 100 G$ is 5 G$
    const l = log([TOPICS.ubi, addrTopic(ALICE), addressTopic("0x" + "00".repeat(19) + "02"), addrTopic("0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1")],
      word(0n) + word(1n).slice(2) + word(100n * G).slice(2) + word(5n * G).slice(2));
    expect(classifyLog(l, new Set())).toEqual({ kind: "ubi", player: ALICE, wei: 5n * G });
  });

  it("counts DailyRewardPaid (V7) and DailyRewardsClaimed (V8) amounts as daily rewards", () => {
    const paid = log([TOPICS.dailyPaid, addrTopic(ALICE)], word(20000n) + word(25n * G).slice(2));
    expect(classifyLog(paid, new Set())).toEqual({ kind: "daily", player: ALICE, wei: 25n * G });
    const claimed = log([TOPICS.dailyClaimed, addrTopic(ALICE)], word(2n) + word(50n * G).slice(2));
    expect(classifyLog(claimed, new Set())).toEqual({ kind: "daily", player: ALICE, wei: 50n * G });
  });

  it("a zero contribution or claim is not an entry", () => {
    expect(classifyLog(log([TOPICS.dailyClaimed, addrTopic(ALICE)], word(0n) + word(0n).slice(2)), new Set())).toBeNull();
  });

  it("UBI is its own figure: it doesn't count as earned, spent or withdrawn", () => {
    const entries = [e("ubi", ALICE, 5n), e("daily", ALICE, 3n)];
    const t = totals(entries, new Set());
    expect(t.ubi).toBe(5n * G);
    expect(t.daily).toBe(3n * G);
    expect(t.earned).toBe(3n * G);
    expect(t.spent).toBe(0n);
    const w = weekly(entries, new Set(), GENESIS_BLOCK + 5);
    expect(w.reduce((acc, r) => acc + r.ubi, 0n)).toBe(5n * G);
    expect(w.reduce((acc, r) => acc + r.earned, 0n)).toBe(3n * G);
  });
});
