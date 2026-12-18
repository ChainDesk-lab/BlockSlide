/**
 * Today's leaderboard: XP and games per player since the last UTC midnight (1:00 AM in Lagos).
 * Pure helpers only. The route at app/api/leaderboard/today reads the chain and calls these.
 */

export const DAY_MS = 86_400_000;

/** The UTC midnight that starts the day containing `nowMs`. */
export function utcDayStartMs(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS) * DAY_MS;
}

/** The next reset (the following UTC midnight). */
export function nextResetMs(nowMs: number): number {
  return utcDayStartMs(nowMs) + DAY_MS;
}

export interface TodayLog {
  /** Block number and log index, used to drop a log that was read twice. */
  block: bigint;
  logIndex: number;
  player: string;
  /** XpEarned: the XP amount. DailyRewardsClaimed: the number of rewards claimed. ScoreSubmitted: unused (0n). */
  amount: bigint;
}

export interface TodayEntry {
  address: string;
  xp: string;
  games: number;
  /** Rewards claimed today (DailyRewardsClaimed events in the day), any earned day. */
  claimed: number;
  /** Unix seconds of the first on-chain play, or null when unknown. */
  firstSeen: number | null;
}

/** Drops repeated logs (same block and log index). Repeated reads of a range can return a log twice. */
export function dedupeLogs(logs: TodayLog[]): TodayLog[] {
  const seen = new Map<string, TodayLog>();
  for (const l of logs) seen.set(`${l.block}:${l.logIndex}`, l);
  return [...seen.values()];
}

/**
 * Sums XP and counts games per player, ranks by XP (most first), then by address so the order is stable.
 * `xpLogs` are XpEarned logs; `scoreLogs` are ScoreSubmitted logs (one game each).
 */
export function aggregateToday(
  xpLogs: TodayLog[],
  scoreLogs: TodayLog[],
  firstSeen: Map<string, number> = new Map(),
  claimLogs: TodayLog[] = [],
): TodayEntry[] {
  const totals = new Map<string, { xp: bigint; games: number; claimed: number }>();
  const row = (player: string) => {
    const key = player.toLowerCase();
    let r = totals.get(key);
    if (!r) { r = { xp: 0n, games: 0, claimed: 0 }; totals.set(key, r); }
    return r;
  };
  for (const l of dedupeLogs(xpLogs)) row(l.player).xp += l.amount;
  for (const l of dedupeLogs(scoreLogs)) row(l.player).games += 1;
  for (const l of dedupeLogs(claimLogs)) row(l.player).claimed += Number(l.amount);
  return [...totals.entries()]
    .filter(([, r]) => r.games > 0 || r.xp > 0n || r.claimed > 0)
    .sort(([a, x], [b, y]) => (x.xp === y.xp ? (a < b ? -1 : a > b ? 1 : 0) : x.xp > y.xp ? -1 : 1))
    .map(([address, r]) => ({
      address,
      xp: r.xp.toString(),
      games: r.games,
      claimed: r.claimed,
      firstSeen: firstSeen.get(address) ?? null,
    }));
}

/** Where a signed-in player stands today: their 1-based rank, or null when they have not played yet. */
export function rankOf(entries: TodayEntry[], address: string | null | undefined): number | null {
  if (!address) return null;
  const key = address.toLowerCase();
  const i = entries.findIndex((e) => e.address === key);
  return i === -1 ? null : i + 1;
}

export interface TodayResponse {
  dayStart: string;
  resetsAt: string;
  /** True when the whole day was read. False means the scan ran out of time; the list may be short. */
  complete: boolean;
  headBlock: number;
  totalPlayers: number;
  entries: TodayEntry[];
  /** The asking player's place in the full ranking (not just the top list); null when they have not played today. */
  you: (TodayEntry & { rank: number }) | null;
  generatedAt: number;
  error?: string;
}
