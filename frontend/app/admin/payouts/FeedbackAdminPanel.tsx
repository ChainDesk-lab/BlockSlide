"use client";

import { useCallback, useEffect, useState } from "react";

/** Feedback bounty submissions: place, wallet, reward and every answer. Export as CSV. */
interface Row { wallet: string; answers: Record<string, string>; submittedAt: string; seq: number | null; rewardG: number }
interface Question { id: string; label: string }

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function FeedbackAdminPanel({ token, onUnauthorized }: { token: string; onUnauthorized: () => void }) {
  const [data, setData] = useState<{ questions: Question[]; rows: Row[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/feedback", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (res?.status === 401) return onUnauthorized();
    if (!res?.ok) { setError("Couldn't load feedback."); return; }
    setData((await res.json()) as { questions: Question[]; rows: Row[] });
  }, [token, onUnauthorized]);

  useEffect(() => { void load(); }, [load]);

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

  return (
    <section className="admin__section" aria-label="Feedback submissions">
      <h2 className="admin__h2">Feedback submissions</h2>
      <p className="admin__meta">{data ? `${data.rows.length} submitted` : "Loading…"}</p>
      <div className="admin__row">
        <button type="button" className="btn btn--xs" onClick={exportCsv} disabled={!data?.rows.length}>Export CSV</button>
      </div>
      {error && <p className="admin__error" role="alert">{error}</p>}
      {data && (
        <div className="admin__scroll">
          <table className="admin__table">
            <thead>
              <tr>
                <th scope="col">Place</th><th scope="col">Wallet</th><th scope="col">G$</th><th scope="col">Submitted</th>
                {data.questions.map((q) => <th key={q.id} scope="col">{q.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.wallet}>
                  <td>{r.seq ?? "—"}</td>
                  <td title={r.wallet}>{short(r.wallet)}</td>
                  <td>{r.rewardG}</td>
                  <td>{new Date(r.submittedAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos" })} WAT</td>
                  {data.questions.map((q) => <td key={q.id}>{r.answers[q.id] ?? ""}</td>)}
                </tr>
              ))}
              {!data.rows.length && <tr><td colSpan={4 + data.questions.length}>No feedback yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
