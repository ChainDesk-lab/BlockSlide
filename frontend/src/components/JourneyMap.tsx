import { useRef } from "react";
import Modal from "./Modal";
import Pip from "./Pip";
import { CloseIcon, CheckCircleIcon } from "./icons";
import { capReached, capTitle, dailyLine, trackStops, type DailyView } from "../lib/dailyReward";
import { countsRule, explainToday, resetTimeLabel } from "../lib/journeyToday";
import type { TodayGame } from "../lib/journeyToday";
import type { JourneyTotals } from "../hooks/useJourneyTotals";

interface JourneyMapProps {
  /** Today's reward progress from the chain. Null while loading: the main track then shows an empty cycle. */
  daily: DailyView | null;
  /** Today's submitted games from the chain (null while loading or unreadable). */
  today: TodayGame[] | null;
  /** Lifetime numbers from the chain and the subgraph. Null fields show a dash. */
  totals: JourneyTotals;
  /** Whether this wallet is verified; unverified players see why their games aren't counting. */
  verified: boolean;
  onClose: () => void;
  onPlay: () => void;
}

const dash = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-US"));

/** Your journey. Every number is from the chain (or the subgraph for games played); nothing is kept on this device. */
export default function JourneyMap({ daily, today, totals, verified, onClose, onPlay }: JourneyMapProps) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const capped = daily ? capReached(daily) : false;
  const track = daily && !capped ? trackStops(daily) : [];
  const nextGame = daily ? (daily.cycleGames >= daily.gamesPerReward ? 1 : daily.cycleGames + 1) : null;
  const explanation = daily && today ? explainToday({ games: today, counted: daily.gamesToday, minScore: daily.minScore, verified }) : null;

  return (
    <Modal open titleId="journey-title" onRequestClose={onClose} className="journey">
      <div className="journey__sheet">
        <header className="journey__head">
          <div>
            <p className="journey__eyebrow">Today&apos;s daily reward</p>
            <h2 id="journey-title" className="journey__title">
              {daily ? (capped ? capTitle(daily.rewardsPerPlayer) : `${daily.cycleGames} of ${daily.gamesPerReward} games`) : "Loading…"}
            </h2>
          </div>
          <button ref={closeRef} type="button" className="btn btn--xs journey__close" onClick={onClose} aria-label="Close journey">
            <CloseIcon size={16} />
          </button>
        </header>

        {daily && <p className="journey__rule">{countsRule(daily.minScore, resetTimeLabel())}</p>}

        {daily ? (
          <>
            {!capped && <ol className="journey__track" aria-label="Games toward today's reward">
              {track.map((s) => (
                <li key={s.index} className={`journey__node ${s.done ? "journey__node--done" : ""} ${s.reward ? "journey__node--reward" : ""} ${nextGame === s.index ? "journey__node--next" : ""}`}>
                  <span className="journey__node-dot" aria-hidden="true">{s.reward ? "G$" : s.done ? <CheckCircleIcon size={14} /> : s.index}</span>
                  <span className="journey__node-label">{s.reward ? `${daily.rewardG} G$` : `Game ${s.index}`}</span>
                </li>
              ))}
            </ol>}
            <p className="journey__daily-line">{dailyLine(daily)}</p>
            {explanation === null && <p className="journey__daily-note">Reading today&apos;s games from Celo…</p>}
            {explanation && explanation.reasons.length > 0 && (
              <ul className="journey__reasons" aria-label="Games that didn't count today">
                {explanation.reasons.map((r) => <li key={r}>{r}</li>)}
              </ul>
            )}
            <p className="journey__daily-note">Claimed today: {daily.rewardsPaidToday} of {daily.rewardsPerPlayer} rewards.</p>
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

        <section className="journey__totals" aria-label="Your totals from Celo">
          <p className="journey__eyebrow">Your totals (from Celo)</p>
          <dl className="journey__totals-grid">
            <div><dt>Games played</dt><dd>{dash(totals.gamesPlayed)}</dd></div>
            <div><dt>Best score</dt><dd>{dash(totals.bestScore)}</dd></div>
            <div><dt>Best tile</dt><dd>{dash(totals.bestTile)}</dd></div>
            <div><dt>XP</dt><dd>{dash(totals.xp)}</dd></div>
            <div><dt>Bounty podiums</dt><dd>{dash(totals.podiums)}</dd></div>
          </dl>
        </section>
      </div>
    </Modal>
  );
}
