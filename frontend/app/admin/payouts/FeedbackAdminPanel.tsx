"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AddressChip, EmptyState, Pill, Section, formatG, type PillTone } from "./AdminUI";

/** Feedback bounty submissions: status, place, wallet, reward and every answer. Approve or reject pending entries; export as CSV. */
type Status = "pending" | "approved" | "paid" | "rejected";
interface Row { wallet: string; answers: Record<string, string>; submittedAt: string; status: Status; place?: number | null; rewardG?: number | null; reason?: string | null }
interface Question { id: string; label: string }

const STATUS: Record<Status, { tone: PillTone; text: string }> = {
  pending: { tone: "pending", text: "Pending" },
  approved: { tone: "approved", text: "Approved" },
  paid: { tone: "paid", text: "Paid" },
  rejected: { tone: "rejected", text: "Rejected" },
};

/** One answer, wrapped. Longer than two lines, it is cut off with a "Show more" button. */
function AnswerCell({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [text]);
  if (!text) return <span className="adm-cell-sub">—</span>;
  return (
    <div>
      <span ref={ref} className={`adm-answer ${open ? "adm-answer--open" : ""}`}>{text}</span>
      {(long || open) && (
        <button type="button" className="adm-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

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

  const rows = data?.rows ?? [];
  const pending = rows.filter((r) => r.status === "pending").length;

  return (
    <Section
      id="feedback"
      title="Feedback"
      description={data ? `${rows.length} submitted · ${pending} waiting for review. Approve gives the next place and its reward; reject takes neither.` : "Loading…"}
      actions={<button type="button" className="admin__ghost" onClick={exportCsv} disabled={!rows.length}>Export CSV</button>}
    >
      {error && <p className="admin__error" role="alert">{error}</p>}
      {!data ? null : !rows.length ? (
        <EmptyState>No feedback yet.</EmptyState>
      ) : (
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">Status</th>
                <th scope="col" className="adm-num">Place</th>
                <th scope="col">Wallet</th>
                <th scope="col" className="adm-num">G$</th>
                <th scope="col">Submitted</th>
                {data.questions.map((q) => <th key={q.id} scope="col">{q.label}</th>)}
                <th scope="col">Decision</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.wallet}>
                  <td>
                    <Pill tone={STATUS[r.status].tone}>{STATUS[r.status].text}</Pill>
                    {r.status === "rejected" && r.reason && <span className="adm-cell-sub">{r.reason}</span>}
                  </td>
                  <td className="adm-num">{r.place ?? "—"}</td>
                  <td><AddressChip address={r.wallet} /></td>
                  <td className="adm-num">{r.rewardG != null ? formatG(r.rewardG) : "—"}</td>
                  <td className="adm-num">
                    {new Date(r.submittedAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} WAT
                  </td>
                  {data.questions.map((q) => <td key={q.id}><AnswerCell text={r.answers[q.id] ?? ""} /></td>)}
                  <td>
                    {r.status === "pending" ? (
                      <div className="adm-decide">
                        <div className="adm-btn-row">
                          <button type="button" className="admin__btn" disabled={busy === r.wallet} onClick={() => void decide(r.wallet, "approve")}>Approve</button>
                          <button type="button" className="admin__ghost" disabled={busy === r.wallet} onClick={() => void decide(r.wallet, "reject")}>Reject</button>
                        </div>
                        <input
                          className="admin__input"
                          aria-label={`Reject reason for ${r.wallet.slice(0, 6)}`}
                          placeholder="Reason if rejected (optional)"
                          maxLength={200}
                          value={reasons[r.wallet] ?? ""}
                          onChange={(e) => setReasons((s) => ({ ...s, [r.wallet]: e.target.value }))}
                        />
                      </div>
                    ) : <span className="adm-cell-sub">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
