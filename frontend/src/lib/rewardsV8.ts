// Daily reward, V8: a reward is earned at submit and claimed on the profile. Pure logic only. The chain is the
// source of truth; these functions shape what it returns into the copy and states the UI shows.
import { parseAbi } from "viem";

/** Game2048 V8 reads, events and the claim call used by the daily reward. */
export const DAILY_REWARD_V8_ABI = parseAbi([
  "function dailyProgress(address player) view returns ((uint256 day, bool enabled, uint256 gamesToday, uint256 gamesPerReward, uint256 rewardsPaidToday, uint256 rewardsPerPlayer, uint256 rewardAmount, uint256 minScore, uint256 budgetLeftToday, uint256 poolBalance, uint256 earnedToday, uint256 claimedToday))",
  "function claimableDailyRewards(address player) view returns (uint256 count, uint256 amount, uint256 oldestExpiry)",
  "function claimDailyRewards()",
  "event DailyRewardEarned(address indexed player, uint256 day, uint256 amount)",
  "event DailyRewardsClaimed(address indexed player, uint256 count, uint256 amount)",
]);

export interface DailyProgressV8Raw {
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
  earnedToday: bigint;
  claimedToday: bigint;
}

export interface ClaimableRaw { count: bigint; amount: bigint; oldestExpiry: bigint }

const WEI = 10n ** 18n;

/** The next-reward cycle: how many of `per` games are in the current cycle (a full cycle reads as per/per). */
export function cycleOf(games: number, per: number): { done: number; of: number } {
  if (per <= 0) return { done: 0, of: 0 };
  if (games <= 0) return { done: 0, of: per };
  const r = games % per;
  return { done: r === 0 ? per : r, of: per };
}

/**
 * The collapsed pill's progress after a game. `gamesBefore` is today's qualifying games before this game
 * (from the chain at game end); the game counts when it is verified and reaches the minimum score.
 */
export function cycleAfterGame(i: { gamesBefore: number; qualifies: boolean; gamesPerReward: number }): { done: number; of: number } {
  return cycleOf(i.gamesBefore + (i.qualifies ? 1 : 0), i.gamesPerReward);
}

export type ClaimView =
  | { kind: "unverified" }
  | {
      kind: "waiting";
      count: number;
      amountG: number;
      /** "Claim 25 G$" or "Claim 50 G$ (2 rewards)". */
      label: string;
      /** "Claim within 6 days", from the oldest unclaimed reward. Null when no expiry is known. */
      expiryLabel: string | null;
    }
  | { kind: "all"; rewardsPerPlayer: number }
  /** toUnlock: rewards still to come today (cap minus cap used). */
  | { kind: "claimed"; claimedToday: number; rewardsPerPlayer: number; toUnlock: number; cycle: { done: number; of: number }; gamesToNext: number; rewardG: number }
  | { kind: "nothing"; cycle: { done: number; of: number }; gamesToNext: number; rewardG: number; rewardsPerPlayer: number };

export interface ClaimViewInput {
  verified: boolean;
  progress: DailyProgressV8Raw | null;
  claimable: ClaimableRaw | null;
  /** Unix seconds now, to turn the oldest expiry into days. */
  nowSec: number;
}

/** Which of the five profile states to show. Waiting rewards come first: they are always the next action. */
export function claimView(i: ClaimViewInput): ClaimView {
  if (!i.verified) return { kind: "unverified" };
  const p = i.progress;
  const rewardG = p ? Number(p.rewardAmount / WEI) : 25;
  const per = p ? Number(p.gamesPerReward) : 7;
  const rewardsPerPlayer = p ? Number(p.rewardsPerPlayer) : 4;
  const claimedToday = p ? Number(p.claimedToday) : 0;
  const capUsed = p ? Number(p.rewardsPaidToday) : 0;
  const gamesToday = p ? Number(p.gamesToday) : 0;
  const cycle = cycleOf(gamesToday, per);
  const gamesToNext = cycle.done === per ? per : per - cycle.done;

  const count = i.claimable ? Number(i.claimable.count) : 0;
  if (count > 0 && i.claimable) {
    const amountG = Number(i.claimable.amount / WEI);
    const label = count === 1 ? `Claim ${amountG} G$` : `Claim ${amountG} G$ (${count} rewards)`;
    let expiryLabel: string | null = null;
    if (i.claimable.oldestExpiry > 0n) {
      const secs = Number(i.claimable.oldestExpiry) - i.nowSec;
      const days = Math.max(0, Math.floor(secs / 86400));
      expiryLabel = days >= 1 ? `Claim within ${days} ${days === 1 ? "day" : "days"}` : "Claim today";
    }
    return { kind: "waiting", count, amountG, label, expiryLabel };
  }
  // Cap used = V7 paid + V8 earned today (the contract's rewardsPaidToday). It is the same on the upgrade day.
  if (capUsed >= rewardsPerPlayer && rewardsPerPlayer > 0) {
    return { kind: "all", rewardsPerPlayer };
  }
  if (claimedToday > 0) {
    return {
      kind: "claimed", claimedToday, rewardsPerPlayer,
      toUnlock: Math.max(0, rewardsPerPlayer - capUsed), cycle, gamesToNext, rewardG,
    };
  }
  return { kind: "nothing", cycle, gamesToNext, rewardG, rewardsPerPlayer };
}

/**
 * What the claim card says when a claim fails. The chain error text is never shown.
 * PoolBalanceLow: the reward is safe and waits for a top-up. NotVerifiedHuman: a verify prompt (`verify`).
 */
export function claimErrorCopy(message: string): { text: string; verify?: boolean } {
  if (/reject|denied|cancel/i.test(message)) return { text: "No worries. Your reward is still waiting." };
  if (/PoolBalanceLow/i.test(message)) return { text: "Your reward is safe. Claim again soon (pool is being topped up)." };
  if (/NothingToClaim/i.test(message)) return { text: "Nothing to claim right now." };
  if (/NotVerifiedHuman/i.test(message)) return { text: "Verify your identity to claim your rewards.", verify: true };
  return { text: "Something went wrong claiming your reward. Nothing was lost. Try again." };
}

/** Sum of rewards the player has earned or claimed today, for a short line under a count. */
export function gamesWord(n: number): string {
  return `${n} ${n === 1 ? "game" : "games"}`;
}

/** Seconds until the next reset: 00:00 UTC, which is 1:00 AM in Lagos (UTC+1, no DST). */
export function secondsUntilReset(nowMs: number): number {
  const day = 86_400_000;
  const next = (Math.floor(nowMs / day) + 1) * day;
  return Math.max(0, Math.floor((next - nowMs) / 1000));
}

/** "Resets in 5h 12m". */
export function resetsIn(nowMs: number): string {
  const s = secondsUntilReset(nowMs);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `Resets in ${h}h ${String(m).padStart(2, "0")}m`;
}

/** A player is "New" when their first on-chain play is within the last 7 days. `firstSeenSec` is unix seconds. */
export function isNewPlayer(firstSeenSec: number | null | undefined, nowSec: number): boolean {
  if (!firstSeenSec || firstSeenSec <= 0) return false;
  return nowSec - firstSeenSec <= 7 * 86400 && firstSeenSec <= nowSec;
}
