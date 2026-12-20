// Today's games for the journey map, from the chain. Pure logic; the chain reads are in hooks/useTodayGames.ts.
//
// The contract's day is UTC (block.timestamp / 1 days), which is 1:00 AM in West Africa Time (WAT, UTC+1).
// A game counts toward today's reward only if its score is at least minScoreToCount and the player was
// verified when it was submitted. The chain counts those games (dailyProgress.gamesToday); this module
// explains the rest.

/** The contract's day boundary, in the words the player sees on the map. */
export const RESET_TIME_LABEL = "1:00 AM";

/** The journey's one-line rule. The minimum comes from the chain (dailyProgress.minScore). */
export function countsRule(minScore: number): string {
  return `Counts saved games scoring ${minScore.toLocaleString("en-US")}+ (verified players). Resets daily at ${RESET_TIME_LABEL}.`;
}

/** Unix seconds at the start of the contract day `day` (UTC midnight, i.e. 1:00 AM WAT). */
export function dayStartSecs(day: number): number {
  return day * 86_400;
}

export interface TodayGame {
  score: number;
}

export interface TodayExplanation {
  /** Games the chain counts toward today's reward (dailyProgress.gamesToday). */
  counted: number;
  /** Games played today that scored below the minimum. */
  underMin: number;
  /** Games at or above the minimum that didn't count, because the player wasn't verified. */
  unverified: number;
  /** Plain-words lines to show under the map. Empty when there's nothing to explain. */
  reasons: string[];
}

/**
 * Why games played today did or didn't count. `counted` comes from the chain; the rest are the games
 * the chain logged today that it did not count. Verification is the current status: a player who verifies
 * now doesn't get earlier games counted, so those show as "verify to start counting" only while unverified.
 */
export function explainToday(input: {
  games: readonly TodayGame[];
  counted: number;
  minScore: number;
  verified: boolean;
}): TodayExplanation {
  const underMin = input.games.filter((g) => g.score < input.minScore).length;
  const atMin = input.games.length - underMin;
  // Games at or above the minimum that the chain didn't count: unverified at submit (we only know the current status).
  const notCountedAtMin = Math.max(0, atMin - input.counted);
  const unverified = input.verified ? 0 : notCountedAtMin;
  const other = input.verified ? notCountedAtMin : 0;

  const reasons: string[] = [];
  if (underMin > 0) reasons.push(`${underMin} ${underMin === 1 ? "game" : "games"} under ${input.minScore.toLocaleString("en-US")} today`);
  if (unverified > 0) reasons.push(`${unverified} ${unverified === 1 ? "game" : "games"} today: verify to start counting`);
  if (other > 0) reasons.push(`${other} ${other === 1 ? "game" : "games"} the chain didn't count today`);
  return { counted: input.counted, underMin, unverified, reasons };
}

/**
 * The first block whose timestamp is at or after `target`, by binary search over [lo, hi]. Returns null when
 * even `hi` is before `target` (nothing has happened since then). `timeOf` reads a block's timestamp.
 */
export async function firstBlockAtOrAfter(
  target: number,
  lo: bigint,
  hi: bigint,
  timeOf: (block: bigint) => Promise<number>,
): Promise<bigint | null> {
  if (lo > hi) return null;
  if ((await timeOf(hi)) < target) return null;
  let a = lo;
  let b = hi;
  while (a < b) {
    const mid = (a + b) / 2n;
    if ((await timeOf(mid)) >= target) b = mid;
    else a = mid + 1n;
  }
  return a;
}
