/**
 * Races with a top-10 badge (docs/design/ACHIEVEMENT_BADGES.md). Add a race here only once its list is built
 * (scripts/badges/race-root.ts writes public/badges/races/<raceId>.json) and the Safe has set its root:
 * the profile reads the file and offers a claim only when the file's root equals raceRoot(raceId) on-chain.
 *
 * raceId is the number of the bounty in config/bounties.ts ("bounty-4" → 4); the badge id is 1000 + raceId.
 */
export interface BadgeRace {
  raceId: number;
  /** config/bounties.ts id of the race. */
  bountyId: string;
  title: string;
}

export const BADGE_RACES: BadgeRace[] = [];
