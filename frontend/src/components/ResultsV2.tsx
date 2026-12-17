import Pip from "./Pip";
import type { PipMood } from "../lib/gameFeel";
import { countNote, dailyLine, type DailyView, type StreakView } from "../lib/dailyReward";
import type { SubmitReward } from "../hooks/useDailyRewards";

export interface ResultsV2Props {
  score: number;
  highestTile: number;
  maxCombo: number;
  won: boolean;
  mood: PipMood;
  newBest: boolean;
  /** The best score before this game (for "above your old best"). */
  prevBestScore: number;
  /** The run was submitted on-chain. */
  saved: boolean;
  /** Today's daily progress from the chain, or null while loading. */
  daily: DailyView | null;
  /** On-chain streak, or null while loading. */
  streak: StreakView | null;
  /** Identity verified for submission; unverified games don't count toward the daily reward. */
  verified: boolean;
  /** Whether this submit paid the daily reward (read from its receipt). */
  reward: SubmitReward;
  onPlayAgain: () => void;
  onJourney: () => void;
}

/** Game-over results card: Pip, score, daily reward, streak, and the two next actions. */
export default function ResultsV2(p: ResultsV2Props) {
  const above = p.score - p.prevBestScore;
  const note = p.daily ? countNote(p.score, p.daily.minScore, p.verified) : null;
  const paid = p.reward.status === "paid" ? p.reward.rewardG : null;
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

      {paid !== null && (
        <div className="results-v2__reward" role="status">
          <span className="results-v2__reward-amount">+{paid.toLocaleString("en-US")} G$</span>
          <span className="results-v2__reward-text">Daily reward paid to your wallet</span>
        </div>
      )}

      {p.daily && (
        <div className="results-v2__daily">
          <p className="results-v2__daily-line">{dailyLine(p.daily)}</p>
          {note && <p className="results-v2__daily-note">{note}</p>}
        </div>
      )}

      <div className="results-v2__stats">
        <div className="results-v2__stat">
          <span className="results-v2__stat-label">Best tile</span>
          <span className="results-v2__stat-value">{p.highestTile.toLocaleString("en-US")}</span>
        </div>
        <div className="results-v2__stat">
          <span className="results-v2__stat-label">Streak</span>
          <span className="results-v2__stat-value">
            {p.streak === null ? "…" : p.streak.days === 0 ? "0" : `${p.streak.days} ${p.streak.days === 1 ? "day" : "days"}`}
          </span>
          {p.streak && p.streak.days > 0 && !p.streak.active && (
            <span className="results-v2__stat-sub">paused: play to restart</span>
          )}
        </div>
        <div className="results-v2__stat">
          <span className="results-v2__stat-label">Best combo</span>
          <span className="results-v2__stat-value">×{p.maxCombo}</span>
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
