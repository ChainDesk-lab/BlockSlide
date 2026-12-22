/**
 * Non-modal notifications: one visible at a time, queued behind it, and held back while the player is moving.
 * Pure rules, so they can be tested without the DOM.
 */
export const TOAST_DEFAULT_MS = 8000;
/** The game counts as "in a move sequence" until this long after the last move. */
export const MOVE_PAUSE_MS = 3000;

export interface QueuedToast {
  id: string;
  duration?: number;
}

/** The toast to show now: the oldest queued one, or nothing while notifications are held back. */
export function visibleToast<T extends QueuedToast>(queue: readonly T[], gated: boolean): T | null {
  if (gated) return null;
  return queue[0] ?? null;
}
