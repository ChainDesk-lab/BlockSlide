/**
 * The daily game reward (contract V7, Game2048.dailyProgress): what the game screen shows, as plain values
 * and copy. Pure, so the numbers and the wording are unit-tested without a wallet or a network.
 *
 * Rules as the contract applies them: a game counts for the UTC day it is submitted on when it is completed,
 * the player is verified, and its score is at least the minimum. Every `gamesPerReward`-th counted game of the
 * day pays `rewardAmount`, at most `rewardsPerPlayer` times a day. A reward is skipped when the day's budget or
 * the contract's pool is used up; the game still counts and the score is still recorded.
 */

/** The fields of Game2048.DailyProgress that the screen needs (bigints from the contract). */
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

const G = 10n ** 18n;

/** A G$ amount (18 decimals) as a whole-number string when it is whole, otherwise to two decimals. */
export function formatG(wei: bigint): string {
  const whole = wei / G;
  const frac = wei % G;
  if (frac === 0n) return whole.toLocaleString("en-US");
  const cents = (frac * 100n) / G;
  return `${whole.toLocaleString("en-US")}.${cents.toString().padStart(2, "0")}`;
}

export interface DailyProgressView {
  /** False when the daily reward is switched off: show nothing. */
  visible: boolean;
  /** Qualifying games today (completed, verified, at least the minimum score). */
  gamesToday: number;
  /** Games in one reward cycle (7). */
  cycle: number;
  /** Games into the current cycle (gamesToday mod cycle), 0 … cycle-1. */
  intoCycle: number;
  /** Games until the next reward is due. */
  untilNextReward: number;
  /** Rewards this player can still earn today under the per-player cap. */
  rewardsLeftToday: number;
  /** Rewards per day for one player, from the contract's dailyRewardsPerPlayer. */
  rewardsPerPlayer: number;
  /** One reward, from the contract's dailyRewardAmount. */
  rewardText: string;
  /** Pool left today: the smaller of today's remaining budget and the contract's balance. */
  poolLeftText: string;
  /** True when no reward can be paid today any more (cap reached, or the pool is empty). */
  poolEmpty: boolean;
  /** The minimum score that counts. */
  minScore: number;
  /** One line for the screen. */
  headline: string;
  /** Explains the cap, the minimum and the reset. */
  explainer: string;
}

const n = (v: bigint) => Number(v);

export function dailyProgressView(p: DailyProgressRaw): DailyProgressView {
  const cycle = Math.max(1, n(p.gamesPerReward));
  const gamesToday = n(p.gamesToday);
  const intoCycle = gamesToday % cycle;
  const untilNextReward = cycle - intoCycle;
  const rewardsLeftToday = Math.max(0, n(p.rewardsPerPlayer) - n(p.rewardsPaidToday));
  const pool = p.budgetLeftToday < p.poolBalance ? p.budgetLeftToday : p.poolBalance;
  const rewardText = `${formatG(p.rewardAmount)} G$`;
  const poolLeftText = `${formatG(pool)} G$`;
  const poolEmpty = pool < p.rewardAmount;
  const perDay = n(p.rewardsPerPlayer);
  const capText = perDay === 1 ? "1 reward" : `${perDay} rewards`;
  const maxPerDay = formatG(p.rewardAmount * p.rewardsPerPlayer);

  const headline = rewardsLeftToday === 0
    ? `Today's rewards are done: ${gamesToday} ${gamesToday === 1 ? "game" : "games"} played`
    : `${intoCycle}/${cycle} games today: ${untilNextReward} more for ${rewardText}`;

  return {
    visible: p.enabled,
    gamesToday,
    cycle,
    intoCycle,
    untilNextReward,
    rewardsLeftToday,
    rewardsPerPlayer: perDay,
    rewardText,
    poolLeftText,
    poolEmpty,
    minScore: n(p.minScore),
    headline,
    explainer: `Every ${cycle}th game you finish today (score ${n(p.minScore)} or more, while verified) pays ${rewardText}, `
      + `up to ${capText} a day (${maxPerDay} G$). The daily pool is shared by all players and resets at 00:00 UTC. `
      + `A game still counts when the pool is empty; only the reward is skipped.`,
  };
}
