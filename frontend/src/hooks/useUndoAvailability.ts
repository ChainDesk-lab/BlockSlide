import { UNDO_ENABLED } from "../lib/constants";
import type { UndoAvailability } from "../lib/undoAvailability";

/**
 * Undo availability for this session. Each undo is charged on-chain as it happens (consumeUndo(player),
 * restricted to the player on the V8 implementation), so it does not wait for the undo-at-submit probe:
 * the operator switch alone decides.
 */
export function useUndoAvailability(): UndoAvailability {
  return UNDO_ENABLED ? { available: true, reason: null } : { available: false, reason: "switched-off" };
}
