/**
 * Daily-streak badges (contracts/BlockSlideStreakBadges.sol). Pure: the hooks read the chain, this decides what
 * the player sees. A tier is claimable only while the current streak is at least the tier (the contract checks
 * Game2048.streakCount(msg.sender) at claim time), so the prompt is shown while the streak is still running.
 */

export const STREAK_TIERS = [3, 7, 14, 30] as const;
export type StreakTier = (typeof STREAK_TIERS)[number];

export type TierState =
  | { tier: StreakTier; kind: "claimed" }
  | { tier: StreakTier; kind: "claimable" }
  | { tier: StreakTier; kind: "locked"; daysToGo: number };

/** Every tier with its state, lowest first. `claimed` holds the tiers the wallet already owns. */
export function tierStates(streak: number, claimed: ReadonlySet<number>): TierState[] {
  return STREAK_TIERS.map((tier) => {
    if (claimed.has(tier)) return { tier, kind: "claimed" as const };
    if (streak >= tier) return { tier, kind: "claimable" as const };
    return { tier, kind: "locked" as const, daysToGo: tier - streak };
  });
}

/**
 * The tier the prompt offers: the highest unclaimed tier the streak has reached. After it is claimed, the next
 * lower unclaimed reached tier is offered, so a player who jumped past 3 and 7 still collects both, one tap each.
 */
export function nextClaimableTier(streak: number, claimed: ReadonlySet<number>): StreakTier | null {
  const reached = STREAK_TIERS.filter((t) => streak >= t && !claimed.has(t));
  return reached.length ? reached[reached.length - 1] : null;
}

/** The prompt's headline, e.g. "7-day streak! Claim your badge". */
export function streakPromptTitle(tier: StreakTier): string {
  return `${tier}-day streak! Claim your badge`;
}

/** The prompt's note, always shown under the button: a badge is only claimable while the streak is running. */
export const STREAK_PROMPT_NOTE = "Claim before your streak ends";

/** The locked tile's progress line, e.g. "Play 4 more days". */
export function daysToGoCopy(daysToGo: number): string {
  return daysToGo === 1 ? "Play 1 more day" : `Play ${daysToGo} more days`;
}

/** The wallet's claimed tiers, from the balances the hook read (tier ids are the tier numbers). */
export function claimedTiers(balances: readonly { tier: number; held: boolean }[]): Set<number> {
  return new Set(balances.filter((b) => b.held).map((b) => b.tier));
}
