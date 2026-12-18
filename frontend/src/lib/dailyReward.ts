// Daily reward and streak helpers for the results card and the journey map.
// Pure logic. The chain is the source of truth: these functions only shape what it returns.
import { parseAbi } from "viem";

/** Game2048 V7 reads and event used by the daily reward. */
export const DAILY_REWARD_ABI = parseAbi([
  "function dailyProgress(address player) view returns ((uint256 day, bool enabled, uint256 gamesToday, uint256 gamesPerReward, uint256 rewardsPaidToday, uint256 rewardsPerPlayer, uint256 rewardAmount, uint256 minScore, uint256 budgetLeftToday, uint256 poolBalance) p)",
  "event DailyRewardPaid(address indexed player, uint256 day, uint256 amount)",
]);

export interface DailyProgressRaw {
  day: bigint;
  enabled: boolean;
  gamesToday: bigint;
  gamesPerReward: bigint;
  rewardsPaidToday: bigint;
  rewardsPerPlayer: bigint;
  rewardAmount: bigint;
  minScore: bigint;
  budgetLeftToday: bigint;
  poolBalance: bigint;
}

export interface DailyView {
  enabled: boolean;
  gamesToday: number;
  gamesPerReward: number;
  rewardsPaidToday: number;
  rewardsPerPlayer: number;
  /** G$ per reward (18 decimals on chain, shown as a whole number). */
  rewardG: number;
  minScore: number;
  /** The pool can pay today's next reward: budget left and balance both cover it. */
  payable: boolean;
  /** Rewards this player can still earn today. */
  rewardsLeft: number;
  /** Games into the current 7-game cycle, 0..gamesPerReward. */
  cycleGames: number;
}

const WEI = 10n ** 18n;

export function toDailyView(p: DailyProgressRaw): DailyView {
  const gamesPerReward = Number(p.gamesPerReward);
  const gamesToday = Number(p.gamesToday);
  const rewardsPaidToday = Number(p.rewardsPaidToday);
  const rewardsPerPlayer = Number(p.rewardsPerPlayer);
  const rewardAmount = p.rewardAmount;
  // A full cycle (7 of 7) shows as complete until the next game starts a new cycle.
  const cycleGames = gamesToday === 0 ? 0 : gamesToday % gamesPerReward === 0 ? gamesPerReward : gamesToday % gamesPerReward;
  return {
    enabled: p.enabled,
    gamesToday,
    gamesPerReward,
    rewardsPaidToday,
    rewardsPerPlayer,
    rewardG: Number(rewardAmount / WEI),
    minScore: Number(p.minScore),
    payable: p.enabled && p.budgetLeftToday >= rewardAmount && p.poolBalance >= rewardAmount,
    rewardsLeft: Math.max(0, rewardsPerPlayer - rewardsPaidToday),
    cycleGames,
  };
}

/** The line under the results score: "4/7 games today · 3 rewards left · 25 G$ each". */
export function dailyLine(d: DailyView): string {
  const parts = [d.gamesToday <= d.gamesPerReward
    ? `${d.gamesToday}/${d.gamesPerReward} games today`
    : `${d.gamesToday} games today · ${d.cycleGames}/${d.gamesPerReward} to next reward`];
  parts.push(`${d.rewardsLeft} ${d.rewardsLeft === 1 ? "reward" : "rewards"} left`);
  parts.push(`${d.rewardG} G$ each`);
  return parts.join(" · ");
}

/** Track stops for the journey map: one per game in the cycle, the reward at the end. */
export function trackStops(d: DailyView): { index: number; done: boolean; reward: boolean }[] {
  return Array.from({ length: d.gamesPerReward }, (_, i) => ({
    index: i + 1,
    done: i < d.cycleGames,
    reward: i + 1 === d.gamesPerReward,
  }));
}

/** Streak on chain: it counts while the last play is within 48 hours (a shield can cover one missed day). */
export interface StreakView {
  days: number;
  /** Still alive: played within the last 48 hours. */
  active: boolean;
  /** Last day to play to keep it, as a unix time in seconds (only when active). */
  keepUntil: number | null;
}

export function streakView(streak: bigint, lastPlay: bigint, nowSec: number): StreakView {
  const days = Number(streak);
  const last = Number(lastPlay);
  if (days === 0 || last === 0) return { days: 0, active: false, keepUntil: null };
  const active = nowSec - last <= 48 * 3600;
  return { days, active, keepUntil: active ? last + 48 * 3600 : null };
}

/** The calendar date in West Africa Time (UTC+1, no DST), as YYYY-MM-DD. */
export function watDate(now: Date): string {
  const wat = new Date(now.getTime() + 60 * 60 * 1000);
  return wat.toISOString().slice(0, 10);
}

/** The Christmas popup shows only on 25 Dec WAT. `?pipDate=YYYY-MM-DD` overrides the date for previews. */
export function christmasDay(now: Date, pipDateOverride: string | null): boolean {
  return pipDayFor(now, pipDateOverride) === "2026-12-25";
}

/** The WAT day the popup is about: the preview override when valid, otherwise today in WAT. */
export function pipDayFor(now: Date, pipDateOverride: string | null): string {
  return pipDateOverride && /^\d{4}-\d{2}-\d{2}$/.test(pipDateOverride) ? pipDateOverride : watDate(now);
}

/**
 * The daily cap is used up: every reward for today is earned, so progress toward the next reward no longer applies.
 * rewardsLeft is rewardsPerPlayer minus the rewards paid today (V7 + V8), the same count the chip uses.
 */
export function capReached(d: { rewardsLeft: number }): boolean {
  return d.rewardsLeft <= 0;
}

/** "All 4 rewards earned today": the short form, for the chip, the pill and the journey title. */
export function capTitle(rewardsPerPlayer: number): string {
  return `All ${rewardsPerPlayer} rewards earned today`;
}

/** The ready-state line when the cap is used: no progress bar toward the G$ reward. */
export function capReadyLine(rewardsPerPlayer: number): string {
  return `${capTitle(rewardsPerPlayer)}. Submit to keep your streak and climb the leaderboard`;
}

