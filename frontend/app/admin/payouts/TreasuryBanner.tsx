"use client";

import { useEffect, useState } from "react";
import { formatG, type TreasuryJson } from "../../../src/lib/treasury";

/**
 * The game treasury on the admin page (/api/treasury): a red warning when free G$ is below the alert line
 * (TREASURY_ALERT_G, default 20,000 G$), otherwise one quiet line. The same reading drives the hourly Telegram
 * alert (/api/treasury/check). Free G$ = balance − G$ reserved for XP conversion claims.
 */
type State = { step: "loading" } | { step: "error" } | { step: "done"; t: TreasuryJson };

const g = (wei: string) => formatG(BigInt(wei));

export function TreasuryBanner() {
  const [state, setState] = useState<State>({ step: "loading" });

  useEffect(() => {
    const ctrl = new AbortController();
    const load = () =>
      fetch("/api/treasury", { cache: "no-store", signal: ctrl.signal })
        .then(async (res) => setState(res.ok ? { step: "done", t: (await res.json()) as TreasuryJson } : { step: "error" }))
        .catch(() => { if (!ctrl.signal.aborted) setState({ step: "error" }); });
    load();
    const timer = setInterval(load, 5 * 60_000);
    return () => { ctrl.abort(); clearInterval(timer); };
  }, []);

  if (state.step === "loading") return null;
  if (state.step === "error") {
    return <p className="admin__funding admin__funding--quiet" role="status">Couldn&apos;t read the game treasury just now.</p>;
  }
  const { t } = state;
  const reserved = t.conversionLive && BigInt(t.reserved) > 0n ? `, ${g(t.reserved)} reserved for XP conversion claims` : "";
  const pools = t.conversionLive && BigInt(t.weeklyPool) > 0n ? BigInt(t.free) / BigInt(t.weeklyPool) : null;
  const line = `${g(t.free)} free (balance ${g(t.balance)}${reserved})`;

  if (!t.low) {
    return (
      <p className="admin__funding admin__funding--ok" role="status">
        Game treasury: {line}. Alert below {g(t.threshold)}.{pools !== null && ` Covers ${pools} more weekly pool${pools === 1n ? "" : "s"} of ${g(t.weeklyPool)}.`}
      </p>
    );
  }
  return (
    <div className="admin__funding admin__funding--warn" role="alert">
      <p><strong>Game treasury low: {line}.</strong> That is below the {g(t.threshold)} alert line.</p>
      <p>
        {pools !== null && `It covers ${pools} more weekly XP conversion pool${pools === 1n ? "" : "s"} of ${g(t.weeklyPool)}. `}
        The Safe can top it up (fundTreasury) or set the conversion pool to 0. Milestone rewards are only paid from free G$.
      </p>
    </div>
  );
}
