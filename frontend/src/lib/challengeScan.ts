/**
 * The server's own search for challenge results on Celo (docs/design/CHALLENGES.md, "Finding results"), so
 * a result never depends on the friend's device reporting it.
 *
 * Every challenge is followed from its creation until its result can no longer change. One shared cursor
 * walks the game's ScoreSubmitted logs; a log's transaction is read (for its seed) only when its player could
 * take a followed challenge (challenges.couldTake), and each game is then judged by challenges.applyGame:
 * the same rules as the device's report, under the same per-challenge lock.
 *
 * Reads: eth_getLogs in chunks of at most 5,000 blocks (forno's limit), each read `repeats` times and merged,
 * because public Celo RPCs sometimes return an empty list for a range that has logs. A failed read stops the
 * run; the cursor only moves past blocks whose logs were all handled, so the next run continues from there.
 *
 * Runs: when someone reads a challenge or a profile that is still waiting (app/api/challenges/…, a few
 * seconds at most), and from the cron (app/api/challenges/scan). At most one run at a time, and at most one
 * start per `minIntervalMs`.
 */
import type { Hash } from "viem";
import { applyGame, couldTake, type ChallengeRecord, type PlayedGame } from "./challenges";
import {
  readBlockTime, readHead, readScoreLogs, readSubmittedGame, type GameTxProblem, type ScoreLog, type SubmittedGame,
} from "./challengeChain";
import {
  cacheGame, cachedGame, claimScanSlot, getChallenge, getChallengeRedis, getScanCursor, saveChallenge, setScanCursor,
  unwatchChallenges, watchedChallenges, withChallengeLock, withScanLock,
} from "./challengeStore";

type Redis = NonNullable<Awaited<ReturnType<typeof getChallengeRedis>>>;

/** What the scan reads from Celo (challengeChain.ts in production; a fake in tests). */
export interface ScanChain {
  head(): Promise<bigint>;
  logs(from: bigint, to: bigint): Promise<ScoreLog[]>;
  game(tx: Hash): Promise<SubmittedGame | GameTxProblem>;
  /** ms */
  blockTime(block: bigint): Promise<number>;
}

export const celoScanChain: ScanChain = {
  head: () => readHead(),
  logs: (from, to) => readScoreLogs(from, to),
  game: (tx) => readSubmittedGame(tx),
  blockTime: (block) => readBlockTime(block),
};

export interface ScanOptions {
  /** Stop starting new reads after this long. */
  budgetMs?: number;
  /** At most one run starts per interval (0: no limit). */
  minIntervalMs?: number;
  /** Blocks per eth_getLogs. */
  chunk?: bigint;
  /** Reads per chunk, merged. */
  repeats?: number;
  /** Chunks read at once. */
  parallel?: number;
  /** Stay this many blocks behind the head. */
  confirmations?: bigint;
  /** With no cursor yet (first run, or Redis was emptied), start at most this far back. */
  initialLookback?: bigint;
  now?: () => number;
}

const DEFAULTS = {
  budgetMs: 4_000,
  minIntervalMs: 10_000,
  chunk: BigInt(process.env.CHALLENGE_SCAN_CHUNK ?? 5_000),
  repeats: Math.max(1, Number(process.env.CHALLENGE_SCAN_REPEATS ?? 2)),
  parallel: 4,
  confirmations: 5n,
  initialLookback: 3n * 24n * 3600n, // ~3 days of 1-second blocks
  now: () => Date.now(),
};

export interface ScanReport {
  ran: boolean;
  /** Why the run stopped (or didn't run). */
  reason: "recent" | "busy" | "nothing_to_follow" | "caught_up" | "budget" | "rpc_error" | "challenge_busy";
  /** Blocks read this run, inclusive (strings for JSON). */
  from: string | null;
  to: string | null;
  /** Challenges followed at the start of the run. */
  followed: number;
  /** Game transactions decoded (not from the cache). */
  gamesRead: number;
  /** Challenges whose result this run recorded or replaced. */
  recorded: string[];
  /** Challenges no longer followed after this run. */
  settled: number;
}

const empty = (reason: ScanReport["reason"], ran: boolean, followed = 0): ScanReport =>
  ({ ran, reason, from: null, to: null, followed, gamesRead: 0, recorded: [], settled: 0 });

/** Looks for followed challenges' results on Celo. Never throws for Celo problems; Redis errors propagate. */
export async function scanForResults(client: Redis, chain: ScanChain = celoScanChain, options: ScanOptions = {}): Promise<ScanReport> {
  const o = { ...DEFAULTS, ...options };
  if (!(await claimScanSlot(client, o.minIntervalMs))) return empty("recent", false);
  const out = await withScanLock(client, o.budgetMs + 30_000, () => run(client, chain, o));
  return out === "busy" ? empty("busy", false) : out;
}

async function readMerged(chain: ScanChain, from: bigint, to: bigint, repeats: number): Promise<ScoreLog[]> {
  const seen = new Map<string, ScoreLog>();
  for (let i = 0; i < repeats; i++) {
    for (const l of await chain.logs(from, to)) seen.set(`${l.tx}:${l.logIndex}`, l);
  }
  return [...seen.values()];
}

const PERMANENT: ReadonlySet<string> = new Set(["reverted", "wrong_contract", "not_a_game", "out_of_range"]);

/** Reads of one game transaction before the run gives up on it (and the next run tries again). */
const GAME_ATTEMPTS = 3;

/**
 * The decoded game for `tx` (cached), "skip" for a transaction that is never a game, or "retry" when it
 * couldn't be read. "not_found"/"pending" for a transaction whose log was already seen means the node that
 * answered is behind (forno sometimes returns no receipt for an hours-old transaction), so it is read again.
 */
async function gameOf(client: Redis, chain: ScanChain, tx: Hash, counter: { reads: number }): Promise<PlayedGame | "skip" | "retry"> {
  const hit = await cachedGame(client, tx);
  if (hit) return hit === "skip" ? "skip" : (JSON.parse(hit) as PlayedGame);
  for (let attempt = 0; attempt < GAME_ATTEMPTS; attempt++) {
    let game: SubmittedGame | GameTxProblem;
    try {
      game = await chain.game(tx);
    } catch {
      continue;
    }
    counter.reads++;
    if (typeof game === "string") {
      if (!PERMANENT.has(game)) continue;
      await cacheGame(client, tx, "skip");
      return "skip";
    }
    await cacheGame(client, tx, JSON.stringify(game));
    return game;
  }
  return "retry";
}

async function run(client: Redis, chain: ScanChain, o: typeof DEFAULTS): Promise<ScanReport> {
  const started = o.now();
  // The head first, then the followed set: a challenge created after this read has its games after this head.
  let head: bigint;
  try {
    head = (await chain.head()) - o.confirmations;
  } catch {
    return empty("rpc_error", true);
  }
  let watched = await watchedChallenges(client);
  const cursor = await getScanCursor(client);
  if (watched.length === 0) {
    if (cursor === null || head > cursor) await setScanCursor(client, head);
    return empty("nothing_to_follow", true);
  }

  const earliest = watched.reduce((m, c) => (BigInt(c.gameBlock) < m ? BigInt(c.gameBlock) : m), BigInt(watched[0].gameBlock));
  const floor = cursor === null ? (head - o.initialLookback > earliest ? head - o.initialLookback : earliest) : cursor + 1n;
  const firstBlock = floor > earliest ? floor : earliest;
  let from = firstBlock;
  let scannedTo = firstBlock - 1n;
  let reason: ScanReport["reason"] = "caught_up";
  const counter = { reads: 0 };
  const recorded = new Set<string>();
  const followed = watched.length;

  scan: while (from <= head) {
    if (o.now() - started >= o.budgetMs && scannedTo >= firstBlock) { reason = "budget"; break; }
    const ranges: [bigint, bigint][] = [];
    for (let f = from; ranges.length < o.parallel && f <= head; f += o.chunk) ranges.push([f, f + o.chunk - 1n > head ? head : f + o.chunk - 1n]);
    let logs: ScoreLog[];
    try {
      logs = (await Promise.all(ranges.map(([f, t]) => readMerged(chain, f, t, o.repeats)))).flat();
    } catch {
      reason = "rpc_error";
      break;
    }
    logs.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);

    for (const log of logs) {
      const candidates = watched.filter((c) => couldTake(c, log.player, log.block));
      if (candidates.length === 0) continue;
      const game = await gameOf(client, chain, log.tx, counter);
      if (game === "skip") continue;
      if (game === "retry") { scannedTo = BigInt(log.block) - 1n; reason = "rpc_error"; break scan; }
      for (const c of candidates) {
        if (game.seed.toLowerCase() !== c.seed.toLowerCase()) continue;
        const res = await withChallengeLock(client, c.id, async () => {
          const cur = await getChallenge(client, c.id);
          if (!cur) return null;
          const v = applyGame(cur, game);
          if (!v.ok || !v.changed) return { record: cur, changed: false };
          await saveChallenge(client, v.record, v.newOpponent);
          return { record: v.record, changed: true };
        });
        if (res === "busy") { scannedTo = BigInt(log.block) - 1n; reason = "challenge_busy"; break scan; }
        if (!res) continue;
        watched = watched.map((w) => (w.id === c.id ? res.record : w));
        if (res.changed) recorded.add(c.id);
      }
    }
    scannedTo = ranges[ranges.length - 1][1];
    await setScanCursor(client, scannedTo);
    from = scannedTo + 1n;
  }
  if (scannedTo >= firstBlock && (cursor === null || scannedTo > cursor)) await setScanCursor(client, scannedTo);

  // A challenge is settled once nothing later on Celo can change it: the scan has passed its result's block,
  // or a block after its expiry.
  let scannedAt: number | null = null;
  if (scannedTo >= firstBlock) scannedAt = await chain.blockTime(scannedTo).catch(() => null);
  const done = watched.filter((c: ChallengeRecord) =>
    (c.result !== null && BigInt(c.result.block) <= scannedTo) || (scannedAt !== null && scannedAt > c.expiresAt));
  await unwatchChallenges(client, done.map((c) => c.id));

  return {
    ran: true, reason,
    from: scannedTo >= firstBlock ? firstBlock.toString() : null,
    to: scannedTo >= firstBlock ? scannedTo.toString() : null,
    followed, gamesRead: counter.reads, recorded: [...recorded], settled: done.length,
  };
}

/** For the API routes: a short scan before answering. Never throws (a failed scan only means no news). */
export async function scanQuietly(client: Redis, budgetMs = DEFAULTS.budgetMs): Promise<ScanReport | null> {
  try {
    const report = await scanForResults(client, celoScanChain, { budgetMs });
    if (report.recorded.length) console.info(`[challenges] scan recorded ${report.recorded.length} result(s): ${report.recorded.join(", ")}`);
    return report;
  } catch (e) {
    console.warn("[challenges] scan failed:", e instanceof Error ? e.message : e);
    return null;
  }
}
