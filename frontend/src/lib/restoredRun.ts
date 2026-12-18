import { keccak256 } from "viem";
import { SESSION_LIMIT_SECS } from "./sessionExpiry";

/**
 * What to do with a finished run that was restored from this device's storage on load.
 * The chain decides, never the local copy alone:
 *  - "wait":    the chain session hasn't been read yet; keep the run hidden until it has.
 *  - "pill":    the run is unsaved and its session is still open: show "Unsaved game · Save it", no modal.
 *  - "saved":   the chain shows this run was saved: drop it silently.
 *  - "expired": the run can no longer be saved (session closed without a save, or past 2 hours): drop it, with one note.
 */
export type RestoredVerdict = "wait" | "pill" | "saved" | "expired";

export type RestoredSession = { active: boolean; startTime: number; seedHash: string };

export function restoredRunVerdict(input: {
  seed: string;
  score: number;
  highestTile: number;
  /** undefined until the chain session has been read. */
  session: RestoredSession | undefined;
  /** The wallet's on-chain best score (bestScore), when loaded. */
  chainBestScore: bigint | undefined;
  nowSecs: number;
  /** True once the session read has taken too long; the run is then shown as unsaved, with no note. */
  readTimedOut?: boolean;
}): RestoredVerdict {
  const { session } = input;
  if (!session) return input.readTimedOut ? "pill" : "wait";

  const matches =
    input.seed.startsWith("0x") &&
    session.seedHash.toLowerCase() === keccak256(input.seed as `0x${string}`).toLowerCase();
  const inWindow = input.nowSecs - session.startTime <= SESSION_LIMIT_SECS;

  // The session for this exact seed is still open on-chain: the run can still be saved.
  if (matches && session.active) return inWindow ? "pill" : "expired";

  // The chain's best is exactly this run's score: it was saved.
  if (input.chainBestScore !== undefined && BigInt(input.score) === input.chainBestScore) return "saved";

  // The session for this seed closed inside the window: only a save closes it that early
  // (expireSession needs the full timeout to pass), so the run was saved.
  if (matches && inWindow) return "saved";

  return "expired";
}

/** "New best" only when the chain's best is known; a local guess never earns the badge. */
export function isNewBest(score: number, bestBefore: number | null): boolean {
  return bestBefore !== null && score > 0 && score > bestBefore;
}
