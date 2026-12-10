/**
 * The server's own search for challenge results (challengeScan.ts): an in-memory Redis with expiry and a fake
 * Celo whose log reads can come back empty or fail. No network.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, Hash, Hex } from "viem";
import { CHALLENGE_TTL_MS, challengeStatus, type ChallengeRecord } from "./challenges";
import type { GameTxProblem, ScoreLog, SubmittedGame } from "./challengeChain";

// ── in-memory Redis (strings with expiry, sorted sets) ─────────────────────────
const clock = { t: Date.UTC(2026, 11, 10, 12, 0, 0) };
const strings = new Map<string, { v: string; exp: number | null }>();
const zsets = new Map<string, Map<string, number>>();
const live = (k: string) => { const e = strings.get(k); if (e && e.exp !== null && e.exp <= clock.t) strings.delete(k); return strings.get(k); };
const redis = {
  get: async (k: string) => live(k)?.v ?? null,
  set: async (k: string, v: string, o?: { NX?: boolean; PX?: number; EX?: number }) => {
    if (o?.NX && live(k)) return null;
    strings.set(k, { v, exp: o?.PX ? clock.t + o.PX : o?.EX ? clock.t + o.EX * 1000 : null });
    return "OK";
  },
  del: async (k: string) => Number(strings.delete(k)),
  mGet: async (ks: string[]) => ks.map((k) => live(k)?.v ?? null),
  incr: async (k: string) => { const e = live(k); const n = Number(e?.v ?? 0) + 1; strings.set(k, { v: String(n), exp: e?.exp ?? null }); return n; },
  zAdd: async (k: string, items: Array<{ score: number; value: string }>) => {
    const z = zsets.get(k) ?? zsets.set(k, new Map()).get(k)!;
    for (const i of items) z.set(i.value, i.score);
    return items.length;
  },
  zRange: async (k: string, start: number, stop: number) =>
    [...(zsets.get(k) ?? new Map()).entries()].sort((a, b) => a[1] - b[1]).slice(start, stop + 1).map(([v]) => v),
  zRem: async (k: string, members: string[]) => members.filter((m) => zsets.get(k)?.delete(m)).length,
  zRemRangeByRank: async () => 0,
};
vi.mock("../../app/api/_lib/redis", () => ({ getRedis: async () => redis }));

import { scanForResults, type ScanChain, type ScanOptions } from "./challengeScan";
import { getChallenge, getScanCursor, indexKey, saveChallenge, saveNewChallenge, setScanCursor } from "./challengeStore";

type R = Parameters<typeof scanForResults>[0];
const client = redis as unknown as R;

// ── fake Celo: block b is mined at T0 + (b - 1060) s; the challenge is created at block 1060 ───────────
const ALICE = "0x00000000000000000000000000000000000000a1" as Address;
const BOB = "0x00000000000000000000000000000000000000b2" as Address;
const CAROL = "0x00000000000000000000000000000000000000c3" as Address;
const SEED = ("0x" + "5c".repeat(31) + "4b") as Hex;
const OTHER = ("0x" + "77".repeat(32)) as Hex;
const T0 = clock.t;
const timeOf = (block: number) => T0 + (block - 1060) * 1000;

class FakeCelo implements ScanChain {
  headBlock = 1_400n;
  list: ScoreLog[] = [];
  decoded = new Map<string, SubmittedGame | GameTxProblem>();
  /** Ranges ("from-to") whose next read returns no logs, once each. */
  emptyOnce = new Set<string>();
  /** Fail any log read that includes this block, until cleared. */
  failAt: number | null = null;
  /** Transactions whose next n reads say "not_found" (a node behind the one that served the log). */
  lagging = new Map<string, number>();
  logReads = 0;
  gameReads: string[] = [];
  async head() { return this.headBlock; }
  async logs(from: bigint, to: bigint) {
    this.logReads++;
    if (this.failAt !== null && BigInt(this.failAt) >= from && BigInt(this.failAt) <= to) throw new Error("rpc down");
    const key = `${from}-${to}`;
    if (this.emptyOnce.delete(key)) return [];
    return this.list.filter((l) => BigInt(l.block) >= from && BigInt(l.block) <= to);
  }
  async game(tx: Hash) {
    this.gameReads.push(tx);
    const n = this.lagging.get(tx) ?? 0;
    if (n > 0) { this.lagging.set(tx, n - 1); return "not_found" as const; }
    return this.decoded.get(tx) ?? ("not_a_game" as const);
  }
  async blockTime(block: bigint) { return timeOf(Number(block)); }

  private n = 0;
  /** A submitted game: its ScoreSubmitted log and its decoded transaction. */
  play(player: Address, block: number, score: number, opts: { seed?: Hex; at?: number } = {}): Hash {
    const tx = ("0x" + (++this.n).toString(16).padStart(64, "0")) as Hash;
    this.list.push({ player, tx, block, logIndex: 0 });
    this.decoded.set(tx, { player, seed: opts.seed ?? SEED, score, highestTile: 1024, moveCount: 600, undosUsed: 0, tx, block, at: opts.at ?? timeOf(block) });
    return tx;
  }
}

let celo: FakeCelo;
const challenge = (over: Partial<ChallengeRecord> = {}): ChallengeRecord => ({
  v: 1, id: "k3J9xQ2mPq7w", challenger: ALICE, seed: SEED, score: 12_340, highestTile: 1024, moveCount: 700,
  gameTx: ("0x" + "11".repeat(32)) as Hash, gameBlock: 1_000, gameAt: timeOf(1_000),
  createdAt: T0, expiresAt: T0 + CHALLENGE_TTL_MS, opponent: null, acceptedAt: null, result: null, ...over,
});
const OPTS: ScanOptions = { minIntervalMs: 0, budgetMs: 60_000, chunk: 100n, parallel: 2, repeats: 2, confirmations: 5n, now: () => clock.t };
const scan = (o: ScanOptions = {}) => scanForResults(client, celo, { ...OPTS, ...o });
const watched = () => [...(zsets.get("challenges:v1:watch")?.keys() ?? [])];

beforeEach(() => {
  strings.clear(); zsets.clear();
  celo = new FakeCelo();
});

describe("the server finds results on Celo itself", () => {
  it("records the accepted friend's game with no report from their device, then stops following the challenge", async () => {
    await saveNewChallenge(client, challenge({ opponent: BOB, acceptedAt: T0 + 5_000 }));
    celo.play(BOB, 1_200, 13_000);
    const r = await scan();
    expect(r).toMatchObject({ ran: true, reason: "caught_up", from: "1000", to: "1395", followed: 1, recorded: ["k3J9xQ2mPq7w"], settled: 1 });
    const c = (await getChallenge(client, "k3J9xQ2mPq7w"))!;
    expect(c.result).toMatchObject({ score: 13_000, block: 1_200 });
    expect(challengeStatus(c, clock.t)).toBe("opponent_won");
    expect(await getScanCursor(client)).toBe(1_395n);
    expect(watched()).toEqual([]);
  });

  it("with no accept, the first player on the seed becomes the opponent and a later player doesn't count", async () => {
    await saveNewChallenge(client, challenge());
    celo.play(CAROL, 1_150, 9_000);
    celo.play(BOB, 1_160, 50_000);
    expect((await scan()).recorded).toEqual(["k3J9xQ2mPq7w"]);
    const c = (await getChallenge(client, "k3J9xQ2mPq7w"))!;
    expect(c).toMatchObject({ opponent: CAROL.toLowerCase(), result: { score: 9_000 } });
    expect(challengeStatus(c, clock.t)).toBe("challenger_won");
    // On Carol's profile, not Bob's.
    expect(zsets.get(indexKey(CAROL))?.has("k3J9xQ2mPq7w")).toBe(true);
    expect(zsets.get(indexKey(BOB))).toBeUndefined();
  });

  it("ignores the challenger, other boards, and games before creation or after expiry; reads only transactions that could matter", async () => {
    await saveNewChallenge(client, challenge({ opponent: BOB, acceptedAt: T0 }));
    const own = celo.play(ALICE, 1_100, 99_999);
    const carol = celo.play(CAROL, 1_110, 99_999); // not the opponent: never read
    const other = celo.play(BOB, 1_120, 99_999, { seed: OTHER });
    const early = celo.play(BOB, 1_130, 99_999, { at: T0 - 3_600_000 });
    const late = celo.play(BOB, 1_140, 99_999, { at: T0 + CHALLENGE_TTL_MS + 1 });
    const r = await scan();
    expect(r.recorded).toEqual([]);
    expect(celo.gameReads).toEqual([other, early, late]);
    expect(celo.gameReads).not.toContain(own);
    expect(celo.gameReads).not.toContain(carol);
    expect((await getChallenge(client, "k3J9xQ2mPq7w"))!.result).toBeNull();
    // Still followed: the scan hasn't reached a block after the expiry yet.
    expect(watched()).toEqual(["k3J9xQ2mPq7w"]);
  });

  it("stops following an unplayed challenge once it has read a block after the expiry", async () => {
    await saveNewChallenge(client, challenge());
    celo.headBlock = BigInt(1_060 + CHALLENGE_TTL_MS / 1000 + 100);
    const r = await scan({ chunk: 50_000n });
    expect(r).toMatchObject({ reason: "caught_up", settled: 1 });
    expect(watched()).toEqual([]);
    expect(challengeStatus((await getChallenge(client, "k3J9xQ2mPq7w"))!, clock.t + CHALLENGE_TTL_MS + 1)).toBe("expired");
  });

  it("an earlier game replaces a later one the device happened to report first", async () => {
    const reported = celo.play(BOB, 1_300, 99_999);
    await saveNewChallenge(client, challenge());
    await saveChallenge(client, challenge({ opponent: BOB, acceptedAt: T0, result: { score: 99_999, highestTile: 2048, moveCount: 900, tx: reported, block: 1_300, at: timeOf(1_300) } }), true);
    celo.play(BOB, 1_200, 10);
    expect((await scan()).recorded).toEqual(["k3J9xQ2mPq7w"]);
    const c = (await getChallenge(client, "k3J9xQ2mPq7w"))!;
    expect(c.result).toMatchObject({ score: 10, block: 1_200 });
    expect(challengeStatus(c, clock.t)).toBe("challenger_won");
  });

  it("reads each range twice and merges, so a range that once comes back empty still finds its game", async () => {
    await saveNewChallenge(client, challenge({ opponent: BOB }));
    celo.play(BOB, 1_250, 20_000);
    celo.emptyOnce.add("1200-1299");
    expect((await scan()).recorded).toEqual(["k3J9xQ2mPq7w"]);
  });

  it("a failed log read stops the run without passing unread blocks; the next run continues and finds the game", async () => {
    await saveNewChallenge(client, challenge({ opponent: BOB }));
    celo.play(BOB, 1_250, 20_000);
    celo.failAt = 1_250;
    const first = await scan({ parallel: 1 });
    expect(first).toMatchObject({ reason: "rpc_error", recorded: [], to: "1199" });
    expect(await getScanCursor(client)).toBe(1_199n);
    celo.failAt = null;
    const second = await scan({ parallel: 1 });
    expect(second).toMatchObject({ reason: "caught_up", from: "1200", recorded: ["k3J9xQ2mPq7w"] });
  });

  it("a game transaction a lagging node can't find yet is read again, then left for the next run, never skipped", async () => {
    await saveNewChallenge(client, challenge({ opponent: BOB }));
    const tx = celo.play(BOB, 1_250, 20_000);
    celo.lagging.set(tx, 2); // found on the third read, in the same run
    expect(await scan()).toMatchObject({ reason: "caught_up", recorded: ["k3J9xQ2mPq7w"] });

    strings.clear(); zsets.clear();
    await saveNewChallenge(client, challenge({ opponent: BOB }));
    celo.lagging.set(tx, 4); // three reads fail: the run stops just before it
    expect(await scan()).toMatchObject({ reason: "rpc_error", to: "1249", recorded: [] });
    expect(await scan()).toMatchObject({ reason: "caught_up", recorded: ["k3J9xQ2mPq7w"] });
  });

  it("stops at its time budget and continues where it stopped", async () => {
    await saveNewChallenge(client, challenge({ opponent: BOB }));
    celo.play(BOB, 1_350, 20_000);
    const reports = [];
    for (let i = 0; i < 10; i++) {
      const r = await scan({ budgetMs: 0, parallel: 1 });
      reports.push(r);
      if (r.reason === "caught_up") break;
    }
    expect(reports.map((r) => r.to)).toEqual(["1099", "1199", "1299", "1395"]);
    expect(reports.at(-1)!.recorded).toEqual(["k3J9xQ2mPq7w"]);
  });

  it("runs at most once per interval, and never twice at once", async () => {
    await saveNewChallenge(client, challenge());
    expect((await scan({ minIntervalMs: 10_000 })).ran).toBe(true);
    expect(await scan({ minIntervalMs: 10_000 })).toMatchObject({ ran: false, reason: "recent" });
    clock.t += 10_001;
    await redis.set("challenges:v1:scan:lock", "someone", { NX: true, PX: 60_000 });
    expect(await scan({ minIntervalMs: 10_000 })).toMatchObject({ ran: false, reason: "busy" });
    clock.t = T0;
  });

  it("with nothing to follow it keeps up with the head, and a challenge made later is still followed", async () => {
    expect(await scan()).toMatchObject({ reason: "nothing_to_follow" });
    expect(await getScanCursor(client)).toBe(1_395n);
    // A challenge on an older game, made now; its friend plays after it.
    await saveNewChallenge(client, challenge({ gameBlock: 900 }));
    celo.headBlock = 1_600n;
    celo.play(BOB, 1_500, 20_000);
    const r = await scan();
    expect(r).toMatchObject({ from: "1396", recorded: ["k3J9xQ2mPq7w"] });
    expect(celo.logReads).toBeLessThanOrEqual(2 * 3); // 1396–1595 only: two chunks, read twice
  });

  it("decodes a game transaction once; a later run reads it from the cache", async () => {
    await saveNewChallenge(client, challenge({ opponent: BOB }));
    celo.play(BOB, 1_200, 5, { seed: OTHER });
    await scan();
    expect(celo.gameReads).toHaveLength(1);
    await setScanCursor(client, 999n);
    await scan();
    expect(celo.gameReads).toHaveLength(1);
  });

  it("a challenge locked by a device report makes the scan stop before that game and pick it up next time", async () => {
    await saveNewChallenge(client, challenge({ opponent: BOB }));
    celo.play(BOB, 1_250, 20_000);
    await redis.set("challenges:v1:lock:k3J9xQ2mPq7w", "report", { NX: true, PX: 30_000 });
    expect(await scan()).toMatchObject({ reason: "challenge_busy", to: "1249", recorded: [] });
    await redis.del("challenges:v1:lock:k3J9xQ2mPq7w");
    expect((await scan()).recorded).toEqual(["k3J9xQ2mPq7w"]);
  });
});
