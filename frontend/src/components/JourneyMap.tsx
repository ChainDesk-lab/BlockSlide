import { useEffect, useRef } from "react";
import Pip from "./Pip";
import { CloseIcon, CheckCircleIcon } from "./icons";
import { journeyStops, nextStop, type GameFeelProgress } from "../lib/gameFeel";
import { dailyLine, trackStops, type DailyView } from "../lib/dailyReward";

interface JourneyMapProps {
  /** Today's reward progress from the chain. Null while loading: the main track then shows an empty cycle. */
  daily: DailyView | null;
  /** This device's own record (secondary section). */
  progress: GameFeelProgress;
  onClose: () => void;
  onPlay: () => void;
}

/** Your journey. The main track is today's daily reward cycle from the chain; the device record sits below. */
export default function JourneyMap({ daily, progress, onClose, onPlay }: JourneyMapProps) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const track = daily ? trackStops(daily) : [];
  const nextGame = daily ? (daily.cycleGames >= daily.gamesPerReward ? 1 : daily.cycleGames + 1) : null;
  const deviceStops = journeyStops(progress);
  const deviceNext = nextStop(deviceStops);

  return (
    <div className="journey" role="dialog" aria-modal="true" aria-labelledby="journey-title">
      <div className="journey__sheet">
        <header className="journey__head">
          <div>
            <p className="journey__eyebrow">Today&apos;s daily reward</p>
            <h2 id="journey-title" className="journey__title">
              {daily ? `${daily.cycleGames} of ${daily.gamesPerReward} games` : "Loading…"}
            </h2>
          </div>
          <button ref={closeRef} type="button" className="btn btn--xs journey__close" onClick={onClose} aria-label="Close journey">
            <CloseIcon size={16} />
          </button>
        </header>

        {daily ? (
          <>
            <ol className="journey__track" aria-label="Games toward today's reward">
              {track.map((s) => (
                <li key={s.index} className={`journey__node ${s.done ? "journey__node--done" : ""} ${s.reward ? "journey__node--reward" : ""} ${nextGame === s.index ? "journey__node--next" : ""}`}>
                  <span className="journey__node-dot" aria-hidden="true">{s.reward ? "G$" : s.done ? <CheckCircleIcon size={14} /> : s.index}</span>
                  <span className="journey__node-label">{s.reward ? `${daily.rewardG} G$` : `Game ${s.index}`}</span>
                </li>
              ))}
            </ol>
            <p className="journey__daily-line">{dailyLine(daily)}</p>
            <p className="journey__daily-note">Up to {daily.rewardsPerPlayer} rewards a day. Games need a score of {daily.minScore}+ and a verified identity.</p>
          </>
        ) : (
          <p className="journey__daily-note">Reading your daily progress from Celo…</p>
        )}

        {daily && (
          <div className="journey__next">
            <Pip mood={daily.rewardsLeft === 0 ? "soft" : "focus"} size={56} />
            <div className="journey__next-text">
              <p className="journey__eyebrow">Next game</p>
              <p className="journey__next-label">
                {daily.rewardsLeft === 0
                  ? "You've used today's rewards"
                  : `Game ${nextGame} of ${daily.gamesPerReward}${nextGame === daily.gamesPerReward ? ` · reward ${daily.rewardG} G$` : ""}`}
              </p>
            </div>
            <button type="button" className="btn btn--primary" onClick={onPlay}>Play for this stop</button>
          </div>
        )}

        <details className="journey__device">
          <summary>Your bests on this device</summary>
          <ol className="journey__stops">
            {deviceStops.map((s) => (
              <li key={s.id} className={`journey__stop ${s.done ? "journey__stop--done" : ""} ${deviceNext?.id === s.id ? "journey__stop--next" : ""}`}>
                <span className="journey__dot" aria-hidden="true">{s.done ? <CheckCircleIcon size={16} /> : null}</span>
                <span className="journey__stop-label">{s.label}</span>
                <span className="journey__stop-state">{s.done ? "Reached" : deviceNext?.id === s.id ? "Next" : ""}</span>
              </li>
            ))}
          </ol>
          <p className="journey__note">Best score {progress.bestScore.toLocaleString("en-US")} · best tile {progress.bestTile.toLocaleString("en-US")} · {progress.games} games. Kept on this device.</p>
        </details>
      </div>
    </div>
  );
}
