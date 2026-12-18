import Modal from "./Modal";
import { unsavedGuardCopy } from "../lib/unsavedGuard";

export interface UnsavedGameGuardProps {
  rewardG: number;
  onSubmit: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

/** Shown when New Game would discard a finished game that was never submitted. Discard is always an explicit tap. */
export default function UnsavedGameGuard({ rewardG, onSubmit, onDiscard, onCancel }: UnsavedGameGuardProps) {
  const copy = unsavedGuardCopy(rewardG);
  return (
    <Modal open titleId="unsaved-game-title" closable onRequestClose={onCancel} returnFocusSelector=".gos-pill" className="unsaved-guard">
      <h2 id="unsaved-game-title" className="unsaved-guard__title">Game not saved</h2>
      <div className="modal__body">
        <p className="unsaved-guard__body">{copy.body}</p>
      </div>
      <div className="modal__footer">
        <button type="button" className="btn btn--primary btn--block" data-autofocus onClick={onSubmit}>{copy.submit}</button>
        <button type="button" className="unsaved-guard__discard" onClick={onDiscard}>{copy.discard}</button>
      </div>
    </Modal>
  );
}
