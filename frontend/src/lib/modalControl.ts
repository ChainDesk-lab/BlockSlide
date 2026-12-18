// Pure rules for the Pip modals: when a modal may be dismissed, where Tab goes, and which popup is due.
import type { SubmitStage } from "./celebration";

/** The game-over modal can't be closed while a submit or a claim is in flight: closing would lose the save or the claim. */
export function sheetClosable(stage: SubmitStage, claimBusy = false): boolean {
  return stage !== "saving" && stage !== "confirm-wallet" && !claimBusy;
}

/** Tab / Shift+Tab inside a dialog: wraps at both ends. `current` is -1 when focus is outside the dialog. */
export function nextFocusIndex(current: number, count: number, shift: boolean): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return shift ? count - 1 : 0;
  return shift ? (current - 1 + count) % count : (current + 1) % count;
}

/** One popup at a time: the Christmas popup waits until the game-over modal and the journey map are closed. */
export function popupDue(i: { christmasDue: boolean; sheetOpen: boolean; journeyOpen: boolean }): boolean {
  return i.christmasDue && !i.sheetOpen && !i.journeyOpen;
}
