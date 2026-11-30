/**
 * Verification gate: unverified players get a few free games, then must verify their face with
 * GoodDollar before starting another one.
 *
 * Games are counted as sessions started on-chain (the subgraph's Player.gamesStarted), so
 * clearing browser storage or switching device doesn't reset the count. The app re-reads the
 * count just before starting a game; a game lasts minutes, far longer than indexing takes.
 * If the count can't be read at all, nobody is blocked by our own outage.
 *
 * This is enforced in the app. The contract itself doesn't yet refuse sessions from unverified
 * players, so someone calling it directly could still play, but they'd still earn no G$.
 */
import type { IdentityStatus } from "../hooks/useIdentity";

const fromEnv = Number(process.env.NEXT_PUBLIC_FREE_UNVERIFIED_GAMES);
/** Free games an unverified player can start. Override with NEXT_PUBLIC_FREE_UNVERIFIED_GAMES. */
export const FREE_UNVERIFIED_GAMES = Number.isInteger(fromEnv) && fromEnv >= 0 ? fromEnv : 3;

export type GateState =
  | { kind: "verified" }                        // no limit
  | { kind: "checking" }                        // identity still loading: don't block yet
  | { kind: "free"; remaining: number }         // unverified, still has free games
  | { kind: "blocked"; pending: boolean };      // unverified and out of free games

export function verificationGate(input: {
  status: IdentityStatus;
  canSubmit: boolean;
  /** Sessions this wallet has started, or null if unknown. */
  gamesStarted: number | null;
  free?: number;
}): GateState {
  const free = input.free ?? FREE_UNVERIFIED_GAMES;
  if (input.canSubmit) return { kind: "verified" };
  if (input.status === "loading" || input.status === "no-wallet") return { kind: "checking" };
  // Unknown count (subgraph down and nothing local): don't lock anyone out on our own failure.
  const used = input.gamesStarted ?? 0;
  if (used < free) return { kind: "free", remaining: free - used };
  return { kind: "blocked", pending: input.status === "pending" };
}
