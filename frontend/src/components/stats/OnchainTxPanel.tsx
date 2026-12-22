import { ChainIcon } from "../icons";
import { BarChart } from "./Charts";
import { StatTile } from "./StatsPanels";
import type { OnchainTxFeed } from "../../hooks/useOnchainTx";

const fmt = new Intl.NumberFormat("en-GB");
const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

const ERROR_TEXT: Record<string, string> = {
  key_missing: "Transaction counts are paused: the explorer key isn't set.",
  key_invalid: "Transaction counts are paused: the explorer key was rejected.",
  plan: "Transaction counts are paused: the explorer plan doesn't cover Celo.",
  rate_limit: "The explorer is rate limiting requests. Counts will catch up on a later refresh.",
  unavailable: "The explorer couldn't be reached. Showing the last counted figures.",
};

export default function OnchainTxPanel({ data, error }: { data: OnchainTxFeed | null; error: boolean }) {
  if (!data) {
    return (
      <section aria-labelledby="stats-onchain" className="stats-onchain">
        <div className="stats2__section-head">
          <h2 id="stats-onchain" className="section-title"><ChainIcon size={18} /> Onchain transactions</h2>
          <p>{error ? "Could not load the count right now." : "Counting…"}</p>
        </div>
      </section>
    );
  }

  const change = data.changePct;
  const changeText = change === null
    ? "No transactions last week to compare"
    : `${change >= 0 ? "+" : ""}${change}% vs last week (${fmt.format(data.lastWeek.count)})`;
  const weekStart = dayFmt.format(new Date(Date.parse(`${data.thisWeek.week}T00:00:00Z`)));
  const series = data.weeks.map((w) => ({
    label: dayFmt.format(new Date(w.start)),
    value: w.count,
  }));
  const minutesAgo = data.updatedAt === null ? null : Math.floor((Date.now() - data.updatedAt) / 60_000);
  const updatedText = minutesAgo === null ? "Not counted yet" : minutesAgo < 1 ? "Updated just now" : `Updated ${minutesAgo} min ago`;
  const errorText = data.error ? ERROR_TEXT[data.error.code] ?? ERROR_TEXT.unavailable : null;
  const partial = !data.complete && data.headBlock !== null;

  return (
    <section aria-labelledby="stats-onchain" className="stats-onchain">
      <div className="stats2__section-head">
        <h2 id="stats-onchain" className="section-title"><ChainIcon size={18} /> Onchain transactions</h2>
        <p>Since 1 Nov 2026, UTC · {updatedText}</p>
      </div>

      <div className="stats2__tiles">
        <StatTile label="Transactions since 1 Nov" value={fmt.format(data.total)} sub={`${data.endpointsDone} of ${data.endpointCount} address feeds caught up`} />
        <StatTile label="This week (Sun to Sat)" value={fmt.format(data.thisWeek.count)} sub={`Week of ${weekStart}. ${changeText}`} tone="green" />
      </div>

      <div className="stats-onchain__goal">
        <div className="stats-onchain__goal-row">
          <p className="kicker">Progress to 100,000</p>
          <p className="stats-onchain__goal-value">{fmt.format(data.total)} of {fmt.format(data.goal)} ({data.progressPct}%)</p>
        </div>
        <div
          className="stats-onchain__bar"
          role="progressbar"
          aria-label="Progress to 100,000 onchain transactions"
          aria-valuemin={0}
          aria-valuemax={data.goal}
          aria-valuenow={Math.min(data.total, data.goal)}
        >
          <span style={{ width: `${data.progressPct}%` }} />
        </div>
      </div>

      <BarChart
        data={series}
        title="Transactions per week"
        subtitle="Weeks run Sunday to Saturday, UTC. The latest week is still in progress."
        note="Counted the same way as the GoodDollar Builders dashboard: every Celo transaction to or from BlockSlide's registered addresses."
        valueLabel="Transactions"
        highlightLast
        xLabels="spread"
      />

      {errorText && <p className="stats-onchain__status" role="status">{errorText}</p>}
      {!errorText && partial && (
        <p className="stats-onchain__status" role="status">Still counting history: {data.endpointsDone} of {data.endpointCount} address feeds have caught up to the chain head. Totals will rise until they all have.</p>
      )}
    </section>
  );
}
