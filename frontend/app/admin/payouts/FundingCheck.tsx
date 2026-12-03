"use client";

import { useEffect, useState } from "react";
import { SHARED_FUNDER_MIN, describeFlag, type FundingFlag } from "../../../src/lib/funding";

/**
 * Who sent CELO to a pending request's wallets (/api/referrals/payouts/funding), shown as a red
 * warning when the referrals look funded by one person. It is a flag for the admin's review only:
 * nothing is rejected automatically, and wallets that couldn't be checked are named, not assumed clean.
 */
interface FundingResult {
  checkedAt: number;
  flags: FundingFlag[];
  ignored: Array<{ address: string; reason: string; referrals: number }>;
  missing: string[];
  incomplete: string[];
  unreadFunders: string[];
  partial: boolean;
}
type State = { step: "loading" } | { step: "error"; message: string } | { step: "done"; result: FundingResult };

const BLOCKSCOUT = "https://celo.blockscout.com/address";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function FundingCheck({ id, token, count, name }: { id: string; token: string; count: number; name: (address: string) => string }) {
  const [state, setState] = useState<State>({ step: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ step: "loading" });
    fetch(`/api/referrals/payouts/funding?id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) { setState({ step: "error", message: `Couldn't check who funded these wallets (${res.status}).` }); return; }
        setState({ step: "done", result: (await res.json()) as FundingResult });
      })
      .catch(() => { if (!ctrl.signal.aborted) setState({ step: "error", message: "Couldn't reach the server to check who funded these wallets." }); });
    return () => ctrl.abort();
  }, [id, token, attempt]);

  const again = <button type="button" className="admin__link" onClick={() => setAttempt((n) => n + 1)}>Check again</button>;

  if (state.step === "loading") {
    return <p className="admin__funding admin__funding--quiet" role="status">Checking who sent CELO to these wallets… (the first check can take up to a minute)</p>;
  }
  if (state.step === "error") {
    return <div className="admin__funding admin__funding--quiet" role="status"><p>{state.message}</p>{again}</div>;
  }

  const { flags, ignored, missing, incomplete, unreadFunders, checkedAt } = state.result;
  const names = (list: string[]) => list.map(name).join(", ");
  const notes = (
    <>
      {missing.length > 0 && <p className="admin__muted">Not checked: {plural(missing.length, "wallet", "wallets")} couldn&apos;t be read in time ({names(missing)}). {again}</p>}
      {incomplete.length > 0 && <p className="admin__muted">{plural(incomplete.length, "wallet has", "wallets have")} a long history, so only the most recent transfers were read ({names(incomplete)}).</p>}
      {unreadFunders.length > 0 && <p className="admin__muted">Couldn&apos;t tell whether {names(unreadFunders)} {unreadFunders.length === 1 ? "is an exchange or a person" : "are exchanges or people"}, so {unreadFunders.length === 1 ? "it is" : "they are"} treated as a person.</p>}
      {ignored.length > 0 && (
        <p className="admin__muted">
          Left out as shared infrastructure: {ignored.map((i) => `${name(i.address)} (${i.reason}; funded ${i.referrals})`).join(", ")}.
        </p>
      )}
      <p className="admin__muted">
        From Blockscout, {new Date(checkedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}; a wallet&apos;s senders are reused for up to 6 hours.
      </p>
    </>
  );

  if (flags.length === 0) {
    return (
      <div className="admin__funding admin__funding--ok" role="status">
        <p>Funding check: no wallet funded {SHARED_FUNDER_MIN} or more of these referrals, and no referral was funded by the referrer or by another referral.</p>
        {notes}
      </div>
    );
  }
  return (
    <div className="admin__funding admin__funding--warn" role="alert">
      <p><strong>Funding warning: these wallets may be controlled by one person.</strong> This is a flag for your review; nothing has been rejected.</p>
      <ul className="admin__funding-flags">
        {flags.map((f, k) => {
          const d = describeFlag(f, name, count);
          return (
            <li key={k}>
              {d.title}
              {f.kind === "shared_funder" && <> <a href={`${BLOCKSCOUT}/${f.funder}`} target="_blank" rel="noopener noreferrer">funder on Blockscout ↗</a></>}
              {d.details.length > 0 && <ul>{d.details.map((t) => <li key={t}>{t}</li>)}</ul>}
            </li>
          );
        })}
      </ul>
      {notes}
    </div>
  );
}
