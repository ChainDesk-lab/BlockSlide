/**
 * Races with a top-10 badge (docs/design/ACHIEVEMENT_BADGES.md). Add a race here in the PR that publishes its
 * reviewed list (scripts/badges/race-root.ts writes public/badges/races/<raceId>.json), before the Safe sets
 * its root: the profile reads the file and offers a claim only when the file's root equals raceRoot(raceId)
 * on-chain, so until then the badge shows as not earned.
 *
 * raceId is the number of the bounty in config/bounties.ts ("bounty-4" → 4); the badge id is 1000 + raceId.
 */
export interface BadgeRace {
  raceId: number;
  /** config/bounties.ts id of the race. */
  bountyId: string;
  title: string;
}

export const BADGE_RACES: BadgeRace[] = [
  // List approved 10 Dec 2026 (release/badges/race-4-list.json): verified at the race's final block 83,793,641.
  { raceId: 4, bountyId: "bounty-4", title: "Season 5 Leaderboard Race" },
];

/**
 * Race top 10 = the first ten wallets of the race's final standings (the bounty page's ranking: race XP,
 * then first seen, then address) that are GoodDollar-verified and not team wallets. frontend/scripts/
 * badge-lists.ts builds the list for review; the Safe sets the root only after the list is reviewed.
 */
export const RACE_BADGE_SIZE = 10;

/**
 * First UBI contribution: the Game2048 upgrade that sends 5% of every Shop payment to GoodDollar UBI
 * went live in this block (Upgraded → 0xe6365e2c…16bd, tx 0x05d6074a…0cb6, 9 Dec 2026 12:50 UTC).
 * UbiContribution events can't exist before it; the contributor list is read from here.
 */
export const UBI_CONTRIBUTIONS_FROM_BLOCK = 84_919_897n;

/** Written by scripts/badges/ubi-root.ts; the claim is offered only when its root equals ubiContributorRoot(). */
export const UBI_LIST_PATH = "/badges/lists/ubi-contributors.json";
