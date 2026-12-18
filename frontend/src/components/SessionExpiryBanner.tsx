import { formatLeft } from "../lib/sessionExpiry";

/**
 * Warning above the board when the on-chain session has 15 minutes or less. Not blocking: the player can keep
 * playing, and Save now ends the run and submits what they have.
 */
export function SessionExpiryBanner({ secondsLeft, onSave, busy }: { secondsLeft: number; onSave: () => void; busy: boolean }) {
  const mins = Math.max(1, Math.ceil(secondsLeft / 60));
  return (
    <div className="expiry-banner" role="status" aria-live="polite">
      <p className="expiry-banner__text">
        Your game expires in {mins} min. Save your score now <span className="expiry-banner__time">({formatLeft(secondsLeft)} left)</span>
      </p>
      <button type="button" className="btn btn--primary btn--sm" onClick={onSave} disabled={busy}>
        Save now
      </button>
    </div>
  );
}

/** The 2-hour session is over: this run can't be saved. Offers a new game. */
export function SessionExpiredNotice({ onNewGame }: { onNewGame: () => void }) {
  return (
    <div className="expiry-banner expiry-banner--expired" role="alert">
      <p className="expiry-banner__text">
        This game&apos;s session expired. Games must be saved within 2 hours, so this run can&apos;t be saved.
      </p>
      <button type="button" className="btn btn--primary btn--sm" onClick={onNewGame}>
        Start a new game
      </button>
    </div>
  );
}

/** Session time left, shown in the game header from 1h30 on. */
export function SessionLeftChip({ secondsLeft }: { secondsLeft: number }) {
  return (
    <span className="session-left" aria-label={`Session time left ${formatLeft(secondsLeft)}`}>
      Session {formatLeft(secondsLeft)} left
    </span>
  );
}
