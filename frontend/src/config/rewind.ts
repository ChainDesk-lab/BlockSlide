/**
 * Rewind (out of moves): roll the board back to the halfway point and play on.
 * Cost in Undo credits, paid one consumeUndo transaction per credit (V8 has no batch call).
 */
export const REWIND_CREDIT_COST = 2;
/** The rewind lands at least this many moves before the current one. */
export const REWIND_MIN_MOVES_BACK = 10;
