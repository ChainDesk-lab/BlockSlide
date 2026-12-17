import { useEffect, useRef } from "react";
import Pip from "./Pip";
import { journeyStops, nextStop, type GameFeelProgress } from "../lib/gameFeel";

interface JourneyMapProps {
  progress: GameFeelProgress;
  onClose: () => void;
  onPlay: () => void;
}

/** Your journey: the milestones on this device, the next stop, and a button to play for it. */
export default function JourneyMap({ progress, onClose, onPlay }: JourneyMapProps) {
  const stops = journeyStops(progress);
  const next = nextStop(stops);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="journey" role="dialog" aria-modal="true" aria-labelledby="journey-title">
      <div className="journey__sheet">
        <header className="journey__head">
          <div>
            <p className="journey__eyebrow">Your journey</p>
            <h2 id="journey-title" className="journey__title">{next ? `${stops.filter((s) => s.done).length} of ${stops.length} stops` : "Every stop reached"}</h2>
          </div>
          <button ref={closeRef} type="button" className="btn btn--xs journey__close" onClick={onClose} aria-label="Close journey">
            ✕
          </button>
        </header>

        <ol className="journey__stops">
          {stops.map((s) => (
            <li key={s.id} className={`journey__stop ${s.done ? "journey__stop--done" : ""} ${next?.id === s.id ? "journey__stop--next" : ""}`}>
              <span className="journey__dot" aria-hidden="true">{s.done ? "✓" : ""}</span>
              <span className="journey__stop-label">{s.label}</span>
              <span className="journey__stop-state">{s.done ? "Reached" : next?.id === s.id ? "Next" : ""}</span>
            </li>
          ))}
        </ol>

        {next ? (
          <div className="journey__next">
            <Pip mood="soft" size={56} />
            <div className="journey__next-text">
              <p className="journey__eyebrow">Next stop</p>
              <p className="journey__next-label">{next.label}</p>
              <p className="journey__next-sub">
                Your best so far: {progress.games === 0 ? "no games yet" : `tile ${progress.bestTile.toLocaleString("en-US")}, score ${progress.bestScore.toLocaleString("en-US")}`}
              </p>
            </div>
            <button type="button" className="btn btn--primary" onClick={onPlay}>Play for this stop</button>
          </div>
        ) : (
          <p className="journey__done">You have reached every stop on this device. Play on to set a new best.</p>
        )}
        <p className="journey__note">Progress is kept on this device.</p>
      </div>
    </div>
  );
}
