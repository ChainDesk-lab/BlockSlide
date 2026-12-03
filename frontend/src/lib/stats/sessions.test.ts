/**
 * The aggregate's per-wallet session log (state.ts SessionLog), used by the referral rules: what it
 * keeps, that keeping only that much gives the same answer as the full history, that it stays in
 * step with the aggregate, and that the backfill (scan.ts backfillSessionLog) fills older history
 * without gaps or double counting. The chain is faked in memory.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toEventSelector } from "viem";
import { MAX_RANGE, REFERRALS_START_BLOCK, blockDay, blockToUnix } from "./config";
import {
  SESSIONS_PER_DAY_KEPT, SESSION_DAYS_KEPT, addSession, applyLogs, backfillSessions, emptyState, ensureSessionLog,
  type RawLog, type StatsState,
} from "./state";
import { referralProgress } from "../referrals";

interface FakeLog { blockNumber: number; logIndex: number; topics: string[] }
const chain = { logs: [] as FakeLog[], reads: [] as Array<[number, number]>, failAt: null as number | null };

vi.mock("viem", async (orig) => ({
  ...(await orig<typeof import("viem")>()),
  createPublicClient: () => ({
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      const from = Number(fromBlock), to = Number(toBlock);
      chain.reads.push([from, to]);
      if (chain.failAt !== null && from <= chain.failAt && chain.failAt <= to) throw new Error("rpc down");
      return chain.logs.filter((l) => l.blockNumber >= from && l.blockNumber <= to).map((l) => ({ ...l, blockNumber: BigInt(l.blockNumber), transactionHash: null }));
    },
  }),
}));

const SESSION = toEventSelector("event SessionStarted(address)");
const SCORE = toEventSelector("event ScoreSubmitted(address,uint256,uint32)");
const topicOf = (n: number) => "0x" + "0".repeat(24) + n.toString(16).padStart(40, "0");
const addrOf = (n: number) => "0x" + n.toString(16).padStart(40, "0");
const DAY = 86_400; // blocks: one per second
let logIndex = 0;
const started = (blockNumber: number, wallet: number): FakeLog => ({ blockNumber, logIndex: logIndex++, topics: [SESSION, topicOf(wallet)] });

/** Deterministic pseudo-random numbers, so a failure always reproduces. */
function rng(seed: number) {
  return () => { seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31; return seed / 2 ** 31; };
}

/** The rule on the full history: at least 3 games on at least 2 UTC days at or after `cutoff`. */
function fullRule(blocks: number[], cutoff: number) {
  const after = blocks.filter((b) => b >= cutoff);
  return after.length >= 3 && new Set(after.map(blockDay)).size >= 2;
}

beforeEach(() => {
  chain.logs = []; chain.reads = []; chain.failAt = null; logIndex = 0;
});

describe("addSession: what each wallet keeps", () => {
  it(`keeps the latest ${SESSION_DAYS_KEPT} days with a game and the latest ${SESSIONS_PER_DAY_KEPT} games on each, in order`, () => {
    const d = (day: number, sec: number) => REFERRALS_START_BLOCK + day * DAY + sec;
    const all = [d(0, 10), d(0, 20), d(0, 30), d(1, 1), d(1, 2), d(1, 3), d(1, 4), d(2, 5), d(3, 6), d(3, 7)];
    const kept = all.reduce<number[]>((acc, b) => addSession(acc, b), []);
    expect(kept).toEqual([d(1, 2), d(1, 3), d(1, 4), d(2, 5), d(3, 6), d(3, 7)]);
    // the order blocks arrive in doesn't matter
    const r = rng(7);
    for (let k = 0; k < 20; k++) {
      const shuffled = [...all].sort(() => r() - 0.5);
      expect(shuffled.reduce<number[]>((acc, b) => addSession(acc, b), [])).toEqual(kept);
    }
  });

  it("what it keeps decides the referral rule exactly as the full history would, for any cutoff", () => {
    const r = rng(42);
    const joinedAt = (cutoff: number) => (blockToUnix(cutoff) - 48 * 3600) * 1000; // so referralProgress's cutoff is `cutoff`
    for (let wallet = 0; wallet < 300; wallet++) {
      const n = 1 + Math.floor(r() * 14);
      const blocks = Array.from({ length: n }, () => REFERRALS_START_BLOCK + Math.floor(r() * 6 * DAY)).sort((a, b) => a - b);
      const kept = blocks.reduce<number[]>((acc, b) => addSession(acc, b), []);
      expect(kept.length).toBeLessThanOrEqual(SESSION_DAYS_KEPT * SESSIONS_PER_DAY_KEPT);
      const log = { coveredFrom: 0, throughBlock: REFERRALS_START_BLOCK + 7 * DAY, wallets: { w: kept } };
      for (const cutoff of [...blocks, ...blocks.map((b) => b + 1), REFERRALS_START_BLOCK]) {
        const now = blockToUnix(REFERRALS_START_BLOCK + 7 * DAY) * 1000;
        expect(referralProgress("w", joinedAt(cutoff), log, now).qualified, `wallet ${wallet} cutoff ${cutoff}`).toBe(fullRule(blocks, cutoff));
      }
    }
  });
});

describe("the session log stays in step with the aggregate", () => {
  it("is started from the checkpoint when missing, malformed or out of step, and kept when in step", () => {
    const s: StatsState = { ...emptyState(), checkpointBlock: 1_000 };
    expect(ensureSessionLog(s)).toEqual({ coveredFrom: 1_001, throughBlock: 1_000, wallets: {} });
    s.sessions!.wallets.x = [900];
    expect(ensureSessionLog(s).wallets.x).toEqual([900]); // in step: kept
    s.checkpointBlock = 2_000; // advanced by something that didn't update the log (an older build, a reseed)
    expect(ensureSessionLog(s)).toEqual({ coveredFrom: 2_001, throughBlock: 2_000, wallets: {} });
    (s as unknown as { sessions: unknown }).sessions = { coveredFrom: "x", wallets: [] };
    expect(ensureSessionLog(s)).toEqual({ coveredFrom: 2_001, throughBlock: 2_000, wallets: {} });
  });

  it("applyLogs records game starts (not other events) and moves the log along with the checkpoint", () => {
    const s: StatsState = { ...emptyState(), checkpointBlock: REFERRALS_START_BLOCK - 1 };
    const b = REFERRALS_START_BLOCK + 100;
    applyLogs(s, [started(b, 1), { blockNumber: b + 1, topics: [SCORE, topicOf(1)], data: "0x" + "0".repeat(128) }, started(b + 2, 2)], b + 10);
    expect(s.sessions).toEqual({ coveredFrom: REFERRALS_START_BLOCK, throughBlock: b + 10, wallets: { [addrOf(1)]: [b], [addrOf(2)]: [b + 2] } });
    applyLogs(s, [started(b + 20, 1)], b + 30);
    expect(s.sessions?.wallets[addrOf(1)]).toEqual([b, b + 20]);
    expect(s.sessions?.throughBlock).toBe(b + 30);
  });
});

describe("filling older history (backfill)", () => {
  it("backfillSessions applies only blocks it hasn't covered yet, so nothing counts twice", () => {
    const s: StatsState = { ...emptyState(), checkpointBlock: 5_000 };
    ensureSessionLog(s); // covers from 5,001
    applyLogs(s, [started(5_500, 1)], 6_000);
    const older = [started(3_000, 1), started(4_999, 1), started(5_500, 1), started(1_000, 1)];
    backfillSessions(s, older, 2_000); // [2,000, 5,000]: 3,000 and 4,999; 5,500 is already in, 1,000 is outside
    expect(s.sessions).toMatchObject({ coveredFrom: 2_000, wallets: { [addrOf(1)]: [3_000, 4_999, 5_500] } });
    backfillSessions(s, older, 2_000); // the same range again changes nothing
    expect(s.sessions?.wallets[addrOf(1)]).toEqual([3_000, 4_999, 5_500]);
  });

  it("backfillSessionLog walks back to the referral start a few chunks at a time, ending where a full scan would", async () => {
    const head = REFERRALS_START_BLOCK + 8 * MAX_RANGE + 123;
    const r = rng(3);
    chain.logs = Array.from({ length: 400 }, () => started(REFERRALS_START_BLOCK - 2 * MAX_RANGE + Math.floor(r() * (head - REFERRALS_START_BLOCK + 2 * MAX_RANGE)), 1 + Math.floor(r() * 5)))
      .sort((a, b) => a.blockNumber - b.blockNumber);
    const recent = chain.logs.filter((l) => l.blockNumber > head - MAX_RANGE);

    // The aggregate just started its log (e.g. right after this deploy): it covers only the last chunk.
    const s: StatsState = { ...emptyState(), checkpointBlock: head - MAX_RANGE };
    applyLogs(s, recent as RawLog[], head);
    vi.stubEnv("STATS_SCAN_REPEATS", "1");
    vi.resetModules();
    const { backfillSessionLog } = await import("./scan");
    vi.unstubAllEnvs();

    const first = await backfillSessionLog(s, 6);
    expect(first).toMatchObject({ chunks: 6, done: false });
    const second = await backfillSessionLog(s, 6);
    expect(second).toMatchObject({ chunks: 2, coveredFrom: REFERRALS_START_BLOCK, done: true });
    expect((await backfillSessionLog(s)).chunks).toBe(0); // nothing left to do
    expect(Math.min(...chain.reads.map(([from]) => from))).toBe(REFERRALS_START_BLOCK); // never reads before the start

    // Same result as applying every game start since the referral start in order.
    const expected: Record<string, number[]> = {};
    for (const l of chain.logs.filter((x) => x.blockNumber >= REFERRALS_START_BLOCK)) {
      const a = addrOf(parseInt(l.topics[1].slice(26), 16));
      expected[a] = addSession(expected[a], l.blockNumber);
    }
    expect(s.sessions?.wallets).toEqual(expected);
  });

  it("a refresh backfills only with what its forward scan left of the 12-chunk budget", async () => {
    vi.resetModules();
    const { backfillBudget } = await import("./scan");
    expect(backfillBudget(1)).toBe(11); // a routine refresh: one forward chunk
    expect(backfillBudget(12)).toBe(0); // a full catch-up: nothing extra
    vi.stubEnv("STATS_BACKFILL_CHUNKS", "4");
    vi.resetModules();
    const capped = await import("./scan");
    vi.unstubAllEnvs();
    expect(capped.backfillBudget(1)).toBe(4);
  });

  it("a chunk that can't be read stops the backfill there, leaving no gap", async () => {
    const head = REFERRALS_START_BLOCK + 4 * MAX_RANGE;
    const s: StatsState = { ...emptyState(), checkpointBlock: head - MAX_RANGE };
    applyLogs(s, [], head);
    chain.failAt = head - 2 * MAX_RANGE - 10; // inside the second chunk back
    vi.stubEnv("STATS_SCAN_REPEATS", "1");
    vi.resetModules();
    const { backfillSessionLog } = await import("./scan");
    vi.unstubAllEnvs();
    const res = await backfillSessionLog(s);
    expect(res).toMatchObject({ chunks: 1, done: false });
    expect(res.coveredFrom).toBe(head - 2 * MAX_RANGE + 1); // the failed chunk is still to do
  }, 15_000);
});
