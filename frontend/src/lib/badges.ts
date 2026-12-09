/**
 * What the profile's Badges section shows (docs/design/ACHIEVEMENT_BADGES.md). Pure: useBadges reads the
 * chain and the race proof files, this decides each tile. The contract's isEligible is the only source of
 * "can claim"; the game's bestTile and streakCount are read only to word the progress.
 */
import type { Hex } from "viem";

export type BadgeKey = "first2048" | "streak7" | "streak30" | "race";

export interface BadgeDef {
  key: BadgeKey;
  /** Token id; null for the race tile, which stands for every race badge (1000 + raceId). */
  id: 1 | 2 | 3 | null;
  name: string;
  rule: string;
  image: string;
}

export const BADGES: readonly BadgeDef[] = [
  { key: "first2048", id: 1, name: "First 2048", rule: "Reach the 2048 tile", image: "/badges/img/first-2048.svg" },
  { key: "streak7", id: 2, name: "7-Day Streak", rule: "Play 7 days in a row", image: "/badges/img/streak-7.svg" },
  { key: "streak30", id: 3, name: "30-Day Streak", rule: "Play 30 days in a row", image: "/badges/img/streak-30.svg" },
  { key: "race", id: null, name: "Race Top 10", rule: "Finish in the top 10 of a Leaderboard Race", image: "/badges/img/race-top-10.svg" },
];

export type ClaimTarget = { type: "badge"; badgeId: 1 | 2 | 3 } | { type: "race"; raceId: number; proof: Hex[] };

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
  held: { 1: boolean; 2: boolean; 3: boolean };
  eligible: { 1: boolean; 2: boolean; 3: boolean };
  bestTile: number;
  streak: number;
  races: RaceRead[];
}

const fmt = (n: number) => n.toLocaleString("en-US");

function progress(def: BadgeDef, r: BadgeReads): string {
  if (def.key === "first2048") return r.bestTile > 0 ? `Best tile ${fmt(r.bestTile)} of 2,048` : def.rule;
  if (def.key === "streak7") return `Current streak ${fmt(r.streak)} of 7 days`;
  if (def.key === "streak30") return `Current streak ${fmt(r.streak)} of 30 days`;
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

    if (def.id !== null) {
      if (reads.held[def.id]) return { def, state: { kind: "earned" } };
      if (canClaim && reads.eligible[def.id]) return { def, state: { kind: "claimable", target: { type: "badge", badgeId: def.id } } };
      return { def, state: { kind: "locked", progress: canClaim ? progress(def, reads) : "Not earned yet" } };
    }

    const held = reads.races.filter((r) => r.held);
    const open = canClaim ? reads.races.find((r) => !r.held && r.proof) : undefined;
    if (open) {
      return { def, state: { kind: "claimable", target: { type: "race", raceId: open.raceId, proof: open.proof! }, detail: open.title } };
    }
    if (held.length > 0) return { def, state: { kind: "earned", detail: raceNames(held) } };
    return { def, state: { kind: "locked", progress: canClaim ? def.rule : "Not earned yet" } };
  });
}

/** Stable key for the claim in flight, so only its button shows progress. */
export const claimKey = (t: ClaimTarget) => (t.type === "badge" ? `badge-${t.badgeId}` : `race-${t.raceId}`);

/** A failed claim in words; null when the player cancelled (nothing to show). */
export function claimErrorMessage(err: unknown): string | null {
  const text = [(err as { shortMessage?: string })?.shortMessage, (err as Error)?.message, String(err)].filter(Boolean).join(" ");
  if (/user (rejected|denied)|rejected the request|denied transaction/i.test(text)) return null;
  if (/AlreadyClaimed/.test(text)) return "You already have this badge.";
  if (/NotEligible/.test(text)) return "This wallet doesn't qualify for that badge yet.";
  if (/RaceClosed/.test(text)) return "Claims for that race are closed.";
  if (/ERC1155InvalidReceiver/.test(text)) return "This wallet is a contract that can't receive badges.";
  return "The claim didn't go through. Please try again.";
}
