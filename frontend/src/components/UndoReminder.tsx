"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import Pip from "./Pip";
import { REWIND_CREDIT_COST } from "../config/rewind";
import { undoPriceText, type UndoReminderKind } from "../lib/undoReminders";

interface ModalProps {
  kind: Exclude<UndoReminderKind, "tight-board">;
  credits: bigint;
  price: bigint | undefined;
  busy: boolean;
  /** Credits already paid toward a Rewind that has not finished (a failed second charge). */
  pendingCharges: number;
  onRewind: () => void;
  onGetUndo: () => void;
  onEndGame: () => void;
}

/** Centred Pip popup shown once per game when the board is out of moves (before the game-over modal). */
export function UndoReminderModal({ kind, credits, price, busy, pendingCharges, onRewind, onGetUndo, onEndGame }: ModalProps) {
  const primaryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { primaryRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onEndGame(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEndGame]);

  if (typeof document === "undefined") return null;
  const withCredits = kind === "out-of-moves-credits";
  const need = REWIND_CREDIT_COST - Number(credits);
  const priceText = undoPriceText(price);
  const body = withCredits
    ? `Out of moves! Rewind to halfway and try again. It costs ${REWIND_CREDIT_COST} Undo credits.`
    : kind === "out-of-moves-short"
      ? `You have ${Number(credits)} Undo${Number(credits) === 1 ? "" : "s"}. Rewind needs ${REWIND_CREDIT_COST}. `
        + (priceText && price !== undefined
          ? `Get ${need} more for ${undoPriceText(price * BigInt(need))}.`
          : `Get ${need} more in the Shop.`)
      : `Undo lets you take back a move.${priceText ? ` Get one for ${priceText}.` : " Get one in the Shop."}`;
  const rewindLabel = busy ? "Rewinding…" : pendingCharges > 0 ? "Finish rewind" : "Rewind to halfway and try again";

  return createPortal(
    <div className="undo-reminder-backdrop">
      <div className="undo-reminder" role="dialog" aria-modal="true" aria-labelledby="undo-reminder-title">
        <button type="button" className="undo-reminder__close" aria-label="Close" onClick={onEndGame}>×</button>
        <Pip mood="focus" size={96} action="idle" />
        <p id="undo-reminder-title" className="undo-reminder__text">{body}</p>
        <div className="undo-reminder__actions">
          {withCredits ? (
            <button ref={primaryRef} type="button" className="btn btn--primary" onClick={onRewind} disabled={busy}>
              {rewindLabel}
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
