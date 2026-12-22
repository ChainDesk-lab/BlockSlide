"use client";

import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import Pip from "./Pip";
import { TIGHT_HINT_MS, tightBoardText, undoPriceText, type UndoReminderKind } from "../lib/undoReminders";

interface ModalProps {
  kind: Exclude<UndoReminderKind, "tight-board">;
  credits: bigint;
  price: bigint | undefined;
  busy: boolean;
  onUseUndo: () => void;
  onGetUndo: () => void;
  onEndGame: () => void;
}

/** Centred Pip popup shown once per game when the board is out of moves (before the game-over modal). */
export function UndoReminderModal({ kind, credits, price, busy, onUseUndo, onGetUndo, onEndGame }: ModalProps) {
  const primaryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { primaryRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onEndGame(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEndGame]);

  if (typeof document === "undefined") return null;
  const withCredits = kind === "out-of-moves-credits";
  const priceText = undoPriceText(price);
  const body = withCredits
    ? "Out of moves! Use an Undo to step back and keep going."
    : `Undo lets you take back a move.${priceText ? ` Get one for ${priceText}.` : " Get one in the Shop."}`;

  return createPortal(
    <div className="undo-reminder-backdrop">
      <div className="undo-reminder" role="dialog" aria-modal="true" aria-labelledby="undo-reminder-title">
        <button type="button" className="undo-reminder__close" aria-label="Close" onClick={onEndGame}>×</button>
        <Pip mood="focus" size={96} action="idle" />
        <p id="undo-reminder-title" className="undo-reminder__text">{body}</p>
        <div className="undo-reminder__actions">
          {withCredits ? (
            <button ref={primaryRef} type="button" className="btn btn--primary" onClick={onUseUndo} disabled={busy}>
              {busy ? "Rewinding…" : `Use Undo (${Number(credits)} left)`}
            </button>
          ) : (
            <button ref={primaryRef} type="button" className="btn btn--primary" onClick={onGetUndo}>Get Undo</button>
          )}
          <button type="button" className="btn btn--tertiary" onClick={onEndGame} disabled={busy}>End game</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** A small, non-blocking Pip hint above the board. Hides itself after a few seconds, or when dismissed. */
export function TightBoardHint({ credits, onDone }: { credits: bigint; onDone: () => void }) {
  const stable = useCallback(onDone, [onDone]);
  useEffect(() => {
    const t = setTimeout(stable, TIGHT_HINT_MS);
    return () => clearTimeout(t);
  }, [stable]);
  return (
    <div className="undo-hint" role="status">
      <Pip mood="focus" size={32} action="idle" />
      <span>{tightBoardText(credits)}</span>
      <button type="button" className="undo-hint__close" aria-label="Dismiss" onClick={stable}>×</button>
    </div>
  );
}
