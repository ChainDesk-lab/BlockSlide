"use client";

/**
 * /stats: G$ earned, spent and withdrawn, all time and since Season 5, with a weekly chart.
 * Source: /api/ledger (src/lib/ledger, definitions in config.ts), not the subgraph.
 */
import { useGLedger } from "../../hooks/useGLedger";
import { formatG, partialNote, totalsRows, weeklySeries } from "../../lib/ledger/display";
import { shortWeek, weekRangeLabel } from "../../lib/stats/statsView";
import { MultiLineChart } from "./Charts";
import { StatTile } from "./StatsPanels";

const S5_LABEL = "17 Nov 2026";

export default function GFlows() {
  const ledger = useGLedger();
  return (
    <section aria-labelledby="stats-gflows">
      <div className="stats2__section-head">
        <h2 id="stats-gflows" className="section-title">G$ flows</h2>
        <p>Earned, spent and withdrawn, from on-chain records</p>
      </div>
      {ledger.state === "loading" && <p className="state-note" role="status">Reading the G$ ledger…</p>}
      {ledger.state === "unavailable" && (
        <p className="state-note state-note--error" role="alert">The G$ ledger can&apos;t be read right now. Nothing is shown rather than guessed.</p>
      )}
      {ledger.state === "ok" && <Body feed={ledger.feed} />}
    </section>
  );
}

function Body({ feed }: { feed: Extract<ReturnType<typeof useGLedger>, { state: "ok" }>["feed"] }) {
  const t = feed.totals;
  const partial = partialNote(feed);
  const rows = totalsRows(feed);
  const { weeks, series } = weeklySeries(feed);
  const range = weekRangeLabel(weeks);
  return (
    <>
      {partial && <p className="stats2__notice" role="status">{partial}. Totals will grow until the history is fully read.</p>}
      <div className="stats2__stack">
        <div className="stats2__tiles">
          <StatTile label="G$ earned by players" value={`${formatG(t.allTime.earned)} G$`} sub={`Since ${S5_LABEL}: ${formatG(t.season5.earned)} G$`} tone="green" />
          <StatTile label="Total G$ distributed" value={`${formatG(t.allTime.distributed)} G$`} sub={`Earned, plus campaign and campus payouts · Since ${S5_LABEL}: ${formatG(t.season5.distributed)} G$`} />
          <StatTile label="G$ spent in the Shop" value={`${formatG(t.allTime.spent)} G$`} sub={`Since ${S5_LABEL}: ${formatG(t.season5.spent)} G$`} />
          <StatTile label="G$ withdrawn" value={`${formatG(t.allTime.withdrawn)} G$`} sub={`Since ${S5_LABEL}: ${formatG(t.season5.withdrawn)} G$`} />
          <StatTile label="UBI contribution" value={`${formatG(t.allTime.ubi)} G$`} sub={`5% of Shop purchases, to GoodDollar's UBI pool · Since ${S5_LABEL}: ${formatG(t.season5.ubi)} G$`} />
        </div>
        <div className="stats2__grid">
          <figure className="stats-chart">
            <figcaption className="stats-chart__head">
              <h3 className="stats-chart__title">G$ totals</h3>
              <p className="stats-chart__note">
                Team wallets ({feed.excludedWallets}) are left out. Season 5 started {S5_LABEL} (block {feed.season5.startBlock.toLocaleString("en-US")}).
              </p>
            </figcaption>
            <table className="stats-gtable">
              <thead><tr><th scope="col">G$</th><th scope="col">All time</th><th scope="col">Since Season 5</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.label} className={[r.sub ? "is-sub" : "", r.muted ? "is-muted" : ""].join(" ").trim() || undefined}>
                    <th scope="row">{r.label}</th><td>{r.allTime}</td><td>{r.season5}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </figure>
          <MultiLineChart
            title="G$ per week: earned, spent, withdrawn"
            subtitle={range ? `Weekly · ${range}` : "Weekly"}
            note="ISO weeks (Monday start, UTC); the last week is still filling. Earned = milestone rewards + race prizes + referral payouts + daily rewards. Campaign and campus payouts count only when matched to their paid transaction by tx hash; they are team outreach, not earned. UBI = the 5% Shop contribution. Withdrawn counts only sends made with Send G$ in the app."
            labels={weeks.map(shortWeek)}
            series={series}
            unit="G$"
          />
        </div>
      </div>
    </>
  );
}
