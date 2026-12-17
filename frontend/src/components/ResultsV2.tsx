import Pip from "./Pip";
import type { PipMood } from "../lib/gameFeel";

export interface ResultsV2Props {
  score: number;
  highestTile: number;
  maxCombo: number;
  moveCount: number;
  won: boolean;
  mood: PipMood;
  newBest: boolean;
  /** The best score before this game (for "above your old best"). */
  prevBestScore: number;
  /** The run was submitted on-chain. */
  saved: boolean;
  onPlayAgain: () => void;
  onJourney: () => void;
}

/** Game-over results card: Pip, score, best tile, combo, and the two next actions. */
export default function ResultsV2(p: ResultsV2Props) {
  const above = p.score - p.prevBestScore;
  return (
    <section className="results-v2" aria-label="Game results">
      <div className="results-v2__top">
        <span className={`results-v2__chip ${p.saved ? "results-v2__chip--saved" : ""}`}>
          {p.saved ? "Saved on Celo" : "Not submitted yet"}
        </span>
      </div>

      <div className="results-v2__hero">
        {p.newBest && <span className="results-v2__bubble">New best!</span>}
        <Pip mood={p.mood} size={132} className="results-v2__pip" />
        <p className="results-v2__label">{p.won ? "You reached 2048" : "Score"}</p>
        <p className="results-v2__score" data-testid="results-score">{p.score.toLocaleString("en-US")}</p>
        {p.newBest && above > 0 && (
          <p className="results-v2__delta">↑ {above.toLocaleString("en-US")} above your old best</p>
        )}
      </div>

      <div className="results-v2__stats">
        <div className="results-v2__stat">
          <span className="results-v2__stat-label">Best tile</span>
          <span className="results-v2__stat-value">{p.highestTile.toLocaleString("en-US")}</span>
        </div>
        <div className="results-v2__stat">
          <span className="results-v2__stat-label">Best combo</span>
          <span className="results-v2__stat-value">×{p.maxCombo}</span>
        </div>
        <div className="results-v2__stat">
          <span className="results-v2__stat-label">Moves</span>
          <span className="results-v2__stat-value">{p.moveCount.toLocaleString("en-US")}</span>
        </div>
      </div>

      <div className="results-v2__actions">
        <button type="button" className="btn btn--primary btn--block" onClick={p.onPlayAgain}>
          Play again
        </button>
        <button type="button" className="btn btn--block results-v2__journey" onClick={p.onJourney}>
          See your journey
        </button>
      </div>
    </section>
  );
}
