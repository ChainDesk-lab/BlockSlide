"use client";

import { useCallback, useEffect, useState } from "react";

/** Feedback bounty submissions: status, place, wallet, reward and every answer. Approve or reject pending entries; export as CSV. */
type Status = "pending" | "approved" | "paid" | "rejected";
interface Row { wallet: string; answers: Record<string, string>; submittedAt: string; status: Status; place?: number | null; rewardG?: number | null; reason?: string | null }
interface Question { id: string; label: string }

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function FeedbackAdminPanel({ token, onUnauthorized }: { token: string; onUnauthorized: () => void }) {
  const [data, setData] = useState<{ questions: Question[]; rows: Row[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/feedback", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (res?.status === 401) return onUnauthorized();
    if (!res?.ok) { setError("Couldn't load feedback."); return; }
    setData((await res.json()) as { questions: Question[]; rows: Row[] });
  }, [token, onUnauthorized]);

  useEffect(() => { void load(); }, [load]);

  const decide = async (wallet: string, decision: "approve" | "reject") => {
    setBusy(wallet);
    setError(null);
    const res = await fetch("/api/admin/feedback", {
      method: "POST",
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ wallet, decision, reason: reasons[wallet] ?? "" }),
    }).catch(() => null);
    setBusy(null);
    if (res?.status === 401) return onUnauthorized();
    if (!res?.ok) {
      const body = (await res?.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error ?? "Couldn't save the decision.");
      return;
    }
    await load();
  };

  const exportCsv = async () => {
    const res = await fetch("/api/admin/feedback?format=csv", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (res?.status === 401) return onUnauthorized();
    if (!res?.ok) { setError("Couldn't export the feedback CSV."); return; }
    const url = URL.createObjectURL(new Blob([await res.text()], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "feedback.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const pending = data?.rows.filter((r) => r.status === "pending").length ?? 0;

  return (
    <section className="admin__section" aria-label="Feedback submissions">
      <h2 className="admin__h2">Feedback submissions</h2>
      <p className="admin__meta">{data ? `${data.rows.length} submitted, ${pending} waiting for review` : "Loading…"}</p>
      <p className="admin__meta">Approve gives the next place and its reward. Reject takes no place and no reward.</p>
      <div className="admin__row">
        <button type="button" className="btn btn--xs" onClick={exportCsv} disabled={!data?.rows.length}>Export CSV</button>
      </div>
      {error && <p className="admin__error" role="alert">{error}</p>}
      {data && (
        <div className="admin__scroll">
          <table className="admin__table">
            <thead>
              <tr>
                <th scope="col">Status</th><th scope="col">Place</th><th scope="col">Wallet</th><th scope="col">G$</th><th scope="col">Submitted</th>
                {data.questions.map((q) => <th key={q.id} scope="col">{q.label}</th>)}
                <th scope="col">Decision</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.wallet}>
                  <td>{r.status}{r.status === "rejected" && r.reason ? `: ${r.reason}` : ""}</td>
                  <td>{r.place ?? "—"}</td>
                  <td title={r.wallet}>{short(r.wallet)}</td>
                  <td>{r.rewardG ?? "—"}</td>
                  <td>{new Date(r.submittedAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos" })} WAT</td>
                  {data.questions.map((q) => <td key={q.id}>{r.answers[q.id] ?? ""}</td>)}
                  <td>
                    {r.status === "pending" ? (
                      <div className="admin__row">
                        <button type="button" className="btn btn--xs" disabled={busy === r.wallet} onClick={() => void decide(r.wallet, "approve")}>Approve</button>
                        <input
                          aria-label={`Reject reason for ${short(r.wallet)}`}
                          placeholder="Reason (optional)"
                          maxLength={200}
                          value={reasons[r.wallet] ?? ""}
                          onChange={(e) => setReasons((s) => ({ ...s, [r.wallet]: e.target.value }))}
                        />
                        <button type="button" className="btn btn--xs" disabled={busy === r.wallet} onClick={() => void decide(r.wallet, "reject")}>Reject</button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
              {!data.rows.length && <tr><td colSpan={6 + data.questions.length}>No feedback yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
