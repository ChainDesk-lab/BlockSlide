/**
 * The one contextual button under the board. Pure, so each state transition can be tested.
 *
 *  - No game in progress (idle, or after a confirmed save): "New Game".
 *  - Starting or saving: disabled while the transaction runs.
 *  - Game in progress (Undo on): "Undo · N"; with 0 credits "Undo · Get more" (opens the Shop).
 *  - Game over and not saved: "Save & new game" (submits the run; a confirmed save starts a new session).
 *  - Out of moves with the Rewind/Undo popup open: the button stays as it was in play.
 *  - Undo off: hidden during play.
 */
import type { SessionPhase } from "../hooks/useGameSession";

export type BoardButton =
  | { kind: "new-game"; label: "New Game"; disabled: boolean }
  | { kind: "starting"; label: "Starting…"; disabled: true }
  | { kind: "saving"; label: "Saving…"; disabled: true }
  | { kind: "save-new"; label: "Save & new game"; disabled: boolean }
  | { kind: "undo"; label: string; disabled: boolean }
  | { kind: "get-more"; label: "Undo · Get more"; disabled: false }
  | { kind: "hidden"; label: null; disabled: true };

export interface BoardButtonInput {
  /** The phase the controls see (after the stuck-session and expired-session adjustments in App). */
  phase: SessionPhase;
  /** A game is on the board. */
  hasGame: boolean;
  /** The game is over (out of moves or won). */
  gameEnded: boolean;
  /** Undo is on for this session (the operator switch and the contract). */
  undoOn: boolean;
  /** Undo credits left: null while the balance loads. */
  credits: bigint | null | undefined;
  /** There is a move to take back. */
  canUndo: boolean;
  undoPending: boolean;
  isPending: boolean;
  /** The Rewind/Undo popup is open. The button keeps its in-play state while it is. */
  reminderOpen: boolean;
}

export function boardButton(i: BoardButtonInput): BoardButton {
  if (i.phase === "starting") return { kind: "starting", label: "Starting…", disabled: true };
  if (i.phase === "submitting" || i.phase === "finalizing") return { kind: "saving", label: "Saving…", disabled: true };
  // A confirmed save: back to New Game, whatever is still on the board.
  if (i.phase === "done") return { kind: "new-game", label: "New Game", disabled: i.isPending };
  // No live session: New Game is always the button (also after the session expired).
  if (i.phase === "idle") return { kind: "new-game", label: "New Game", disabled: i.isPending };

  // phase "active": a session is live.
  if (i.hasGame && i.gameEnded && !i.reminderOpen) return { kind: "save-new", label: "Save & new game", disabled: i.isPending };
  if (!i.undoOn || !i.hasGame) return { kind: "hidden", label: null, disabled: true };
  if (i.credits === 0n) return { kind: "get-more", label: "Undo · Get more", disabled: false };
  const shown = i.credits === null || i.credits === undefined ? "…" : String(i.credits);
  return {
    kind: "undo",
    label: `Undo · ${shown}`,
    disabled: !i.canUndo || i.undoPending || i.isPending || i.credits === null || i.credits === undefined,
  };
}
