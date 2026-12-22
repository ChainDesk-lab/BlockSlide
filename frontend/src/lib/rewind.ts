import { REWIND_CREDIT_COST, REWIND_MIN_MOVES_BACK } from "../config/rewind";

/**
 * The move count a Rewind lands on: halfway, but at least REWIND_MIN_MOVES_BACK moves back.
 * Null when the game is too short to rewind at all.
 */
export function rewindTarget(moveCount: number): number | null {
  if (moveCount < REWIND_MIN_MOVES_BACK) return null;
  return Math.min(Math.floor(moveCount / 2), moveCount - REWIND_MIN_MOVES_BACK);
}

/** Whether the Rewind offer applies: not used this game, a checkpoint exists, and enough credits remain. */
export function rewindOffer(i: {
  moveCount: number;
  usedThisGame: boolean;
  hasCheckpoint: boolean;
  credits: bigint | null;
  pendingCharges: number;
}): boolean {
  if (i.usedThisGame || i.credits === null) return false;
  if (rewindTarget(i.moveCount) === null || !i.hasCheckpoint) return false;
  const remaining = REWIND_CREDIT_COST - i.pendingCharges;
  return remaining > 0 && i.credits >= BigInt(remaining);
}

/**
 * Pay the Rewind cost one credit at a time. `spend` sends one consumeUndo and resolves true once it confirms.
 * Stops at the first failure and reports how many credits are already paid, so a retry pays only the rest.
 * The caller rewinds only when `done` is true.
 */
export async function chargeRewind(i: {
  alreadyCharged: number;
  spend: () => Promise<boolean>;
  cost?: number;
}): Promise<{ done: boolean; charged: number }> {
  const cost = i.cost ?? REWIND_CREDIT_COST;
  let charged = i.alreadyCharged;
  while (charged < cost) {
    const ok = await i.spend();
    if (!ok) return { done: false, charged };
    charged++;
  }
  return { done: true, charged };
}
