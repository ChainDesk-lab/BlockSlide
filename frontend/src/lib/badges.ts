/**
 * What the profile's Badges section shows (docs/design/ACHIEVEMENT_BADGES.md). Pure: useBadges reads the
 * chain and the proof files, this decides each tile. The contract's isEligible is the only source of
 * "can claim" for the game badges; the game's bestTile and streakCount are read only to word the progress.
 */
import type { Hex } from "viem";

export type GameBadgeId = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const GAME_BADGE_IDS: readonly GameBadgeId[] = [1, 2, 3, 4, 5, 6, 7];
export const UBI_BADGE_ID = 8;

export type BadgeKey =
  | "firstGame" | "reached512" | "reached1024" | "first2048"
  | "streak3" | "streak7" | "streak30"
  | "ubi" | "race";

export type BadgeGroup = "tiles" | "streaks" | "community";

export const BADGE_GROUPS: readonly { key: BadgeGroup; title: string }[] = [
  { key: "tiles", title: "Tiles" },
  { key: "streaks", title: "Streaks" },
  { key: "community", title: "Community" },
];

export interface BadgeDef {
  key: BadgeKey;
  /** Token id; null for the race tile, which stands for every race badge (1000 + raceId). */
  id: GameBadgeId | typeof UBI_BADGE_ID | null;
  group: BadgeGroup;
  name: string;
  rule: string;
  image: string;
}

export const BADGES: readonly BadgeDef[] = [
  { key: "firstGame", id: 1, group: "tiles", name: "First Game", rule: "Finish your first game", image: "/badges/img/first-game.svg" },
  { key: "reached512", id: 2, group: "tiles", name: "Reached 512", rule: "Reach the 512 tile", image: "/badges/img/reached-512.svg" },
  { key: "reached1024", id: 3, group: "tiles", name: "Reached 1024", rule: "Reach the 1024 tile", image: "/badges/img/reached-1024.svg" },
  { key: "first2048", id: 4, group: "tiles", name: "First 2048", rule: "Reach the 2048 tile", image: "/badges/img/first-2048.svg" },
  { key: "streak3", id: 5, group: "streaks", name: "3-Day Streak", rule: "Play 3 days in a row", image: "/badges/img/streak-3.svg" },
  { key: "streak7", id: 6, group: "streaks", name: "7-Day Streak", rule: "Play 7 days in a row", image: "/badges/img/streak-7.svg" },
  { key: "streak30", id: 7, group: "streaks", name: "30-Day Streak", rule: "Play 30 days in a row", image: "/badges/img/streak-30.svg" },
  {
    key: "ubi", id: UBI_BADGE_ID, group: "community", name: "First UBI Contribution",
    rule: "Buy anything in the Shop: 5% goes to GoodDollar UBI. The contributor list is updated weekly; you can claim after the next update.",
    image: "/badges/img/ubi-contribution.svg",
  },
  { key: "race", id: null, group: "community", name: "Race Top 10", rule: "Finish in the top 10 of a Leaderboard Race", image: "/badges/img/race-top-10.svg" },
];

export type ClaimTarget =
  | { type: "badge"; badgeId: GameBadgeId }
  | { type: "ubi"; proof: Hex[] }
  | { type: "race"; raceId: number; proof: Hex[] };

export type BadgeTileState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "earned"; detail?: string }
  | { kind: "claimable"; target: ClaimTarget; detail?: string }
  | { kind: "locked"; progress: string };

export interface RaceRead {
  raceId: number;
  title: string;
  held: boolean;
  /** The wallet's proof, only when it is valid against the root set on-chain (badgeProof.claimableProof). */
  proof: Hex[] | null;
}

export interface BadgeReads {
  held: Record<GameBadgeId | typeof UBI_BADGE_ID, boolean>;
  eligible: Record<GameBadgeId, boolean>;
  bestTile: number;
  streak: number;
  /** The wallet's contributor proof, only when valid against ubiContributorRoot() (badgeProof.claimableUbiProof). */
  ubiProof: Hex[] | null;
  races: RaceRead[];
}

const fmt = (n: number) => n.toLocaleString("en-US");

const TILE_TARGET: Partial<Record<BadgeKey, number>> = { reached512: 512, reached1024: 1024, first2048: 2048 };
const STREAK_TARGET: Partial<Record<BadgeKey, number>> = { streak3: 3, streak7: 7, streak30: 30 };

function progress(def: BadgeDef, r: BadgeReads): string {
  const tile = TILE_TARGET[def.key];
  if (tile) return r.bestTile > 0 ? `Best tile ${fmt(r.bestTile)} of ${fmt(tile)}` : def.rule;
  const days = STREAK_TARGET[def.key];
  if (days) return `Current streak ${fmt(r.streak)} of ${days} days`;
  return def.rule;
}

function raceNames(races: RaceRead[]): string {
  return races.length === 1 ? races[0].title : `${races.length} races: ${races.map((r) => r.title).join(", ")}`;
}

/**
 * One state per badge. `canClaim` is true only on the player's own profile with their own wallet
 * connected; elsewhere nothing is claimable and unearned badges read "Not earned yet".
 */
export function badgeTiles(reads: BadgeReads | "loading" | "error", canClaim: boolean): { def: BadgeDef; state: BadgeTileState }[] {
  return BADGES.map((def) => {
    if (reads === "loading") return { def, state: { kind: "loading" } };
    if (reads === "error") return { def, state: { kind: "unavailable" } };
    const locked = (text: string): BadgeTileState => ({ kind: "locked", progress: canClaim ? text : "Not earned yet" });

    if (def.id === UBI_BADGE_ID) {
      if (reads.held[UBI_BADGE_ID]) return { def, state: { kind: "earned" } };
      if (canClaim && reads.ubiProof) return { def, state: { kind: "claimable", target: { type: "ubi", proof: reads.ubiProof } } };
      return { def, state: locked(def.rule) };
    }
    if (def.id !== null) {
      if (reads.held[def.id]) return { def, state: { kind: "earned" } };
      if (canClaim && reads.eligible[def.id]) return { def, state: { kind: "claimable", target: { type: "badge", badgeId: def.id } } };
      return { def, state: locked(progress(def, reads)) };
    }

    const held = reads.races.filter((r) => r.held);
    const open = canClaim ? reads.races.find((r) => !r.held && r.proof) : undefined;
    if (open) {
      return { def, state: { kind: "claimable", target: { type: "race", raceId: open.raceId, proof: open.proof! }, detail: open.title } };
    }
    if (held.length > 0) return { def, state: { kind: "earned", detail: raceNames(held) } };
    return { def, state: locked(def.rule) };
  });
}

/** Stable key for the claim in flight, so only its button shows progress. */
export const claimKey = (t: ClaimTarget) => (t.type === "badge" ? `badge-${t.badgeId}` : t.type === "ubi" ? "ubi" : `race-${t.raceId}`);

/** A failed claim in words; null when the player cancelled (nothing to show). */
export function claimErrorMessage(err: unknown): string | null {
  const text = [(err as { shortMessage?: string })?.shortMessage, (err as Error)?.message, String(err)].filter(Boolean).join(" ");
  if (/user (rejected|denied)|rejected the request|denied transaction/i.test(text)) return null;
  if (/AlreadyClaimed/.test(text)) return "You already have this badge.";
  if (/NotEligible/.test(text)) return "This wallet doesn't qualify for that badge yet.";
  if (/RaceClosed/.test(text)) return "Claims for that race are closed.";
  if (/UbiListClosed/.test(text)) return "Claims for this badge are paused while the contributor list is updated.";
  if (/ERC1155InvalidReceiver/.test(text)) return "This wallet is a contract that can't receive badges.";
  return "The claim didn't go through. Please try again.";
}
