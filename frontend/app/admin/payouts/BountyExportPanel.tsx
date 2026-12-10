"use client";

import { useState } from "react";
import { bounties } from "../../../src/config/bounties";
import type { BountyFundingFlag } from "../../../src/lib/bountyExport";

/**
 * Bounties with categories: download the final lists (CSV to review, JSON for the Safe payout file:
 * ops/make-bounty-payout.ts) and run the shared-funder check on every qualifier (/api/admin/bounty-export).
 */
interface FundingResult {
  qualifiers: number;
  flags: BountyFundingFlag[];
  ignored: Array<{ address: string; reason: string }>;
  missing: string[];
  incomplete: string[];
  unreadFunders: string[];
  partial: boolean;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function describe(f: BountyFundingFlag): string {
  switch (f.kind) {
    case "shared_funder":
      return `${short(f.funder)} sent CELO to ${f.qualifiers.length} qualifiers (${f.qualifiers.map(short).join(", ")})${f.alsoFundedTeam.length ? ` and to team wallet ${f.alsoFundedTeam.map(short).join(", ")}` : ""}.`;
    case "shared_with_team":
      return `${short(f.funder)} sent CELO to qualifier ${f.qualifiers.map(short).join(", ")} and to team wallet ${f.team.map(short).join(", ")}.`;
    case "funded_by_qualifier":
      return `Qualifier ${short(f.from)} sent ${f.celo} CELO to qualifier ${short(f.qualifier)} (${f.n} transfer${f.n === 1 ? "" : "s"}).`;
    case "funded_by_team":
      return `Team wallet ${short(f.team)} sent ${f.celo} CELO to qualifier ${short(f.qualifier)}${f.gasTopUp ? " (the gas top-up wallet: normal for email sign-ins)" : ""}.`;
  }
}

export function BountyExportPanel({ token, onUnauthorized }: { token: string; onUnauthorized: () => void }) {
  const options = bounties.filter((b) => b.categories);
  const [id, setId] = useState(options[options.length - 1]?.id ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [funding, setFunding] = useState<FundingResult | null>(null);
  if (options.length === 0) return null;

  const call = async (query: string) => {
    const res = await fetch(`/api/admin/bounty-export?id=${encodeURIComponent(id)}${query}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }).catch(() => null);
    if (!res) throw new Error("Couldn't reach the server.");
    if (res.status === 401) { onUnauthorized(); throw new Error("Your admin session ended. Sign in again."); }
    if (res.status === 409) throw new Error("This bounty hasn't started yet.");
    if (!res.ok) throw new Error(`The server answered ${res.status}. Try again in a minute.`);
    return res;
  };
  const download = async (format: "csv" | "json") => {
    setBusy(format); setError(null);
    try {
      const res = await call(format === "csv" ? "&format=csv" : "");
      const blob = format === "csv" ? await res.blob() : new Blob([JSON.stringify(await res.json(), null, 2)], { type: "application/json" });
      const name = format === "csv"
        ? /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `${id}-final-lists.csv`
        : `${id}-final-lists.json`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };
  const check = async () => {
    setBusy("funding"); setError(null); setFunding(null);
    try {
      const body = (await (await call("&funding=1")).json()) as { funding?: FundingResult };
      if (!body.funding) throw new Error("The funding check didn't run (Redis unavailable?).");
      setFunding(body.funding);
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };

  return (
    <section className="card admin__bounty" aria-label="Bounty final lists">
      <p className="admin__label">Bounty final lists</p>
      <p className="admin__hint">
        Top 5, Shoppers and Daily players qualifiers with their shares, plus each day&apos;s top 3. Lists are provisional until the bounty
        has ended and every check is complete (the file says so). Approve them, then make the Safe payout file with
        <code> ops/make-bounty-payout.ts</code> from the JSON.
      </p>
      <div className="admin__toolbar">
        {options.length > 1 && (
          <select value={id} onChange={(e) => { setId(e.target.value); setFunding(null); }} aria-label="Bounty">
            {options.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
          </select>
        )}
        <button type="button" className="admin__ghost" onClick={() => download("csv")} disabled={!!busy}>{busy === "csv" ? "Preparing CSV…" : "Download final lists (CSV)"}</button>
        <button type="button" className="admin__ghost" onClick={() => download("json")} disabled={!!busy}>{busy === "json" ? "Preparing JSON…" : "Download for payout (JSON)"}</button>
        <button type="button" className="admin__ghost" onClick={check} disabled={!!busy}>{busy === "funding" ? "Checking funders…" : "Check shared funders"}</button>
      </div>
      {error && <p className="admin__error" role="alert">{error}</p>}
      {funding && (
        <div className="admin__funding">
          <p className="admin__hint">
            {funding.flags.length === 0
              ? `No shared CELO funders among ${funding.qualifiers} qualifiers or with team wallets.`
              : `${funding.flags.length} warning${funding.flags.length === 1 ? "" : "s"} for ${funding.qualifiers} qualifiers:`}
          </p>
          {funding.flags.length > 0 && <ul>{funding.flags.map((f, i) => <li key={i}>{describe(f)}</li>)}</ul>}
          {funding.ignored.length > 0 && <p className="admin__muted">Left out as infrastructure: {funding.ignored.map((x) => `${short(x.address)} (${x.reason})`).join("; ")}.</p>}
          {funding.partial && (
            <p className="admin__error">
              Not complete: {funding.missing.length} wallet(s) couldn&apos;t be read, {funding.incomplete.length} have a longer history than was read,
              {" "}{funding.unreadFunders.length} funder(s) couldn&apos;t be identified. Run the check again.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
