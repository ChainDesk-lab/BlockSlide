import { keccak256 } from "viem";
import { SESSION_LIMIT_SECS } from "./sessionExpiry";

/**
 * What to do with a finished run restored from this device's storage on load. The chain's session decides:
 *  - "wait":    the session hasn't been read yet; keep the run hidden until it has.
 *  - "pill":    the session for this run is still open and inside its window: show "Unsaved game · Save it", no modal.
 *  - "expired": the session for this run is still open but past SESSION_TIMEOUT: it can't be saved. Drop it, with one note.
 *  - "saved":   anything else. The session is closed (the run was submitted, or it was closed later) or belongs to
 *               another game (this run was replaced). Drop it silently: no note.
 */
export type RestoredVerdict = "wait" | "pill" | "expired" | "saved";

export type RestoredSession = { active: boolean; startTime: number; seedHash: string };

export function restoredRunVerdict(input: {
  seed: string;
  /** undefined until the chain session has been read. */
  session: RestoredSession | undefined;
  nowSecs: number;
  /** True once the session read has taken too long; the run is then shown as unsaved, with no note. */
  readTimedOut?: boolean;
}): RestoredVerdict {
  const { session } = input;
  if (!session) return input.readTimedOut ? "pill" : "wait";

  const matches =
    input.seed.startsWith("0x") &&
    session.seedHash.toLowerCase() === keccak256(input.seed as `0x${string}`).toLowerCase();
  if (!matches || !session.active) return "saved";

  // Same contract rule as submitScore: past SESSION_TIMEOUT the chain refuses the save.
  const elapsed = input.nowSecs - session.startTime;
  return elapsed > SESSION_LIMIT_SECS ? "expired" : "pill";
}

/** "New best" only against the wallet's on-chain best read when the game started; without it, no badge. */
export function isNewBest(score: number, bestAtStart: number | null): boolean {
  return bestAtStart !== null && score > 0 && score > bestAtStart;
}
