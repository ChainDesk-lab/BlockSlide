import { useAuth } from "../auth/AuthContext";
import Pip from "./Pip";
import { SessionPhase } from "../hooks/useGameSession";
import { IdentityStatus } from "../hooks/useIdentity";
import { GameState } from "../lib/gameLogic";
import { boardButton } from "../lib/boardButton";
import { useState } from "react";

interface GameControlsProps {
  state: GameState | null;
  phase: SessionPhase;
  isPending: boolean;
  isWrongChain: boolean;
  identityStatus: IdentityStatus;
  /** True only if THIS wallet passes the contract's isWhitelisted check — the
   * actual on-chain gate for submitScore. identityStatus === "verified" is
   * broader (it also covers wallets merely linked to a verified identity,
   * which can claim but can't submit), so it can't be used for this hint. */
  canSubmitScore: boolean;
  onNewGame: () => void;
  onSubmit: () => void;
  /** Undo is available this session (operator switch on AND upgraded contract). */
  undoAvailable?: boolean;
  /** Credits usable this game; null while the balance is still loading. */
  undoCredits?: bigint | null;
  /** There is a move to take back (and the game wasn't won). */
  canUndo?: boolean;
  onUndo?: () => void;
  /** An undo's transaction is confirming: Pip rewinds while the credit is spent. */
  undoPending?: boolean;
  /** The Rewind/Undo popup is open: the board button keeps its in-play state meanwhile. */
  reminderOpen?: boolean;
  /** Undo · Get more: open the Shop on Undo (the run is kept). */
  onGetMore?: () => void;
  /** Save & new game: submit the finished run; a confirmed save starts a new session. */
  onSaveAndNew?: () => void;
  /** End & save mid-game (after the player confirms): submit the current run. */
  onEndAndSave?: () => void;
  /** Which controls to render: the board's (new game, undo, move hints), the submit card's
   * (submit, submitting, finalizing and their hints), or both (default, unchanged). */
  part?: "all" | "board" | "submit";
}

export default function GameControls({
  state,
  phase,
  isPending,
  identityStatus,
  canSubmitScore,
  onNewGame,
  onSubmit,
  undoAvailable,
  undoCredits,
  canUndo,
  onUndo,
  undoPending,
  reminderOpen,
  onGetMore,
  onSaveAndNew,
  onEndAndSave,
  part = "all",
}: GameControlsProps) {
  const { isConnected } = useAuth();
  const [confirmEnd, setConfirmEnd] = useState(false);
  const gameEnded = state && (state.over || state.won);
  const board = part !== "submit", submit = part !== "board";
  const bb = boardButton({
    phase,
    hasGame: !!state,
    gameEnded: !!gameEnded,
    undoOn: !!undoAvailable && !!onUndo,
    credits: undoCredits,
    canUndo: !!canUndo,
    undoPending: !!undoPending,
    isPending,
    reminderOpen: !!reminderOpen,
  });
  const undoTitle =
    undoCredits === null || undoCredits === undefined
      ? "Checking your Undo credits…"
      : undoCredits === 0n
        ? "No undo credits left for this game — get some in the shop"
        : !canUndo
          ? "Make a move first — Undo takes back your last move"
          : `Take back your last move (${Number(undoCredits)} credit${undoCredits === 1n ? "" : "s"} left; one credit, charged on-chain now)`;

  return (
    <div className={`controls controls--${part}`}>
      {/* The one board button: New Game, Undo · N, Undo · Get more, Unsaved game, or nothing (see lib/boardButton.ts). */}
      {board && bb.kind === "new-game" && (
        <button className="btn btn--primary" onClick={onNewGame} disabled={bb.disabled}>
          {isPending ? <Spinner /> : bb.label}
        </button>
      )}

      {board && bb.kind === "starting" && (
        <button className="btn btn--primary" disabled>
          <Spinner /> {bb.label}
        </button>
      )}

      {board && bb.kind === "saving" && (
        <button className="btn btn--secondary" disabled>
          <Spinner /> {bb.label}
        </button>
      )}

      {board && bb.kind === "save-new" && (
        <button className="btn btn--primary" onClick={onSaveAndNew} disabled={bb.disabled}>
          {isPending ? <Spinner /> : bb.label}
        </button>
      )}

      {/* End & save mid-game: a small action with a confirm. The run is submitted; then New Game shows. */}
      {board && phase === "active" && state && !gameEnded && onEndAndSave && (
        confirmEnd ? (
          <p className="controls__hint">
            End this game and save your score of {state.score.toLocaleString()}?{" "}
            <button className="btn btn--xs" onClick={() => { setConfirmEnd(false); onEndAndSave(); }}>End &amp; save</button>{" "}
            <button className="btn btn--xs" onClick={() => setConfirmEnd(false)}>Keep playing</button>
          </p>
        ) : (
          <button className="btn btn--xs" onClick={() => setConfirmEnd(true)} disabled={isPending}>End &amp; save</button>
        )
      )}

      {/* Submit Score button is always shown once the game ends — the contract
          itself rejects the tx if this wallet isn't whitelisted, and that
          revert is caught and surfaced via the error banner / hint below. */}
      {submit && phase === "active" && gameEnded && (
        <button
          className="btn btn--secondary"
          onClick={onSubmit}
          disabled={isPending}
        >
          {isPending ? <Spinner /> : "Submit Score"}
        </button>
      )}

      {submit && phase === "submitting" && (
        <button className="btn btn--secondary" disabled>
          <Spinner /> Submitting…
        </button>
      )}

      {submit && phase === "finalizing" && (
        <button className="btn btn--secondary" disabled>
          <Spinner /> Finalizing your game…
        </button>
      )}

      {board && bb.kind === "undo" && (
        <button className="btn btn--tertiary undo-btn" onClick={onUndo} disabled={bb.disabled} title={undoTitle}>
          {undoPending ? (
            <span className="undo-btn__pending"><Pip mood="focus" size={22} action="saving" /> Rewinding…</span>
          ) : (
            bb.label
          )}
        </button>
      )}

      {board && bb.kind === "get-more" && (
        <button className="btn btn--tertiary undo-btn" onClick={onGetMore} title="Buy Undo credits in the Shop. Your run is kept.">
          {bb.label}
        </button>
      )}

      {/* Contextual hints */}
      {board && !isConnected && phase === "active" && !gameEnded && (
        <p className="controls__hint">Arrow keys · WASD · swipe to move</p>
      )}
      {submit && !isConnected && phase === "active" && gameEnded && (
        <p className="controls__hint">Connect your wallet to submit your score on-chain</p>
      )}
      {board && !isConnected && (phase === "idle" || phase === "done") && !state && (
        <p className="controls__hint">Connect your wallet to save your scores on-chain</p>
      )}
      {board && isConnected && !gameEnded && phase === "active" && (
        <p className="controls__hint">Arrow keys · WASD · swipe to move</p>
      )}
      {submit && isConnected && !canSubmitScore && phase === "active" && gameEnded && (
        <p className="controls__hint">
          {identityStatus === "verified"
            ? "Your GoodDollar verification is on a different wallet — switch to it to submit your score on-chain."
            : "Verify your identity to submit your score on-chain"}
        </p>
      )}
    </div>
  );
}

function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}
