"use client";

import { useEffect, useState } from "react";
import { SHARED_FUNDER_MIN, describeFlag, type FundingFlag } from "../../../src/lib/funding";
import type { FundingGate } from "../../../src/lib/adminModel";
import { Alert } from "./AdminUI";

/**
 * Who sent CELO to a pending request's wallets (/api/referrals/payouts/funding). Shared funders are a red
 * warning for the admin's review only: nothing is rejected automatically. Wallets that couldn't be checked
 * are an amber alert, and they hold up Pay (the card reads the state through onStatus).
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

export function FundingCheck({ id, token, count, name, onStatus }: {
  id: string;
  token: string;
  count: number;
  name: (address: string) => string;
  /** Tells the parent whether Pay may be used yet. */
  onStatus?: (gate: FundingGate) => void;
}) {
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

  useEffect(() => {
    if (!onStatus) return;
    if (state.step === "loading") onStatus({ step: "loading" });
    else if (state.step === "error") onStatus({ step: "error" });
    else onStatus({ step: "done", missing: state.result.missing.length, incomplete: state.result.incomplete.length });
    // onStatus is the card's setter; it doesn't change identity in a way that matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const again = <button type="button" className="admin__link" onClick={() => setAttempt((n) => n + 1)}>Check again</button>;

  if (state.step === "loading") {
    return <p className="admin__hint" role="status">Checking who sent CELO to these wallets… (the first check can take up to a minute)</p>;
  }
  if (state.step === "error") {
    return <Alert tone="warn"><p>{state.message}</p>{again}</Alert>;
  }

  const { flags, ignored, missing, incomplete, unreadFunders, checkedAt } = state.result;
  const names = (list: string[]) => list.map(name).join(", ");
  const unchecked = missing.length + incomplete.length;

  return (
    <>
      {unchecked > 0 && (
        <Alert tone="warn">
          <p><strong>{plural(unchecked, "wallet", "wallets")} not fully checked.</strong> Pay stays off until the check is complete, or you override it.</p>
          {missing.length > 0 && <p>Couldn&apos;t be read in time: {names(missing)}. {again}</p>}
          {incomplete.length > 0 && <p>{plural(incomplete.length, "wallet has", "wallets have")} a long history, so only the most recent transfers were read: {names(incomplete)}.</p>}
        </Alert>
      )}
      {flags.length > 0 && (
        <Alert tone="error">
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
        </Alert>
      )}
      {flags.length === 0 && unchecked === 0 && (
        <Alert tone="ok"><p>Funding check: no wallet funded {SHARED_FUNDER_MIN} or more of these referrals, and no referral was funded by the referrer or by another referral.</p></Alert>
      )}
      {unreadFunders.length > 0 && <p className="admin__muted">Couldn&apos;t tell whether {names(unreadFunders)} {unreadFunders.length === 1 ? "is an exchange or a person" : "are exchanges or people"}, so {unreadFunders.length === 1 ? "it is" : "they are"} treated as a person.</p>}
      {ignored.length > 0 && (
        <p className="admin__muted">Left out as shared infrastructure: {ignored.map((i) => `${name(i.address)} (${i.reason}; funded ${i.referrals})`).join(", ")}.</p>
      )}
      <p className="admin__muted">From Blockscout, {new Date(checkedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}; a wallet&apos;s senders are reused for up to 6 hours.</p>
    </>
  );
}
