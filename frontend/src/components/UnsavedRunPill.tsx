/**
 * A finished game from before this visit that is still unsaved and whose session is open. Shown above the
 * board instead of the result modal; tapping it opens the result sheet.
 */
export default function UnsavedRunPill({ score, onOpen }: { score: number; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="gos-pill"
      onClick={onOpen}
      aria-label={`Unsaved game, score ${score.toLocaleString()}. Open to save it`}
      data-testid="unsaved-run-pill"
    >
      <span>Unsaved game: {score.toLocaleString()}</span>
      <span className="gos-pill__unsaved">Save it</span>
    </button>
  );
}
