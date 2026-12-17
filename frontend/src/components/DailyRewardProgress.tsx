import { useAuth } from "../auth/AuthContext";
import { useDailyProgress } from "../hooks/useDailyProgress";

/** The daily game reward on the game screen and the results card: progress today, the pool, and the cap. */
export default function DailyRewardProgress() {
  const { address } = useAuth();
  const { view, isLoading } = useDailyProgress(address);
  if (!address || isLoading || !view || !view.visible) return null;

  const pct = Math.round((view.intoCycle / view.cycle) * 100);
  return (
    <section className="card daily-reward" aria-label="Daily game reward">
      <h3 className="kicker kicker--green">Daily reward</h3>
      <p className="daily-reward__headline">{view.headline}</p>
      <div
        className="daily-reward__bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={view.cycle}
        aria-valuenow={view.intoCycle}
        aria-label={`${view.intoCycle} of ${view.cycle} games toward the next reward`}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
      <p className="daily-reward__pool">
        {view.poolEmpty
          ? "The daily pool is empty for now. Your games still count."
          : `${view.poolLeftText} left in today's pool`}
      </p>
      <p className="daily-reward__explainer">{view.explainer}</p>
    </section>
  );
}
