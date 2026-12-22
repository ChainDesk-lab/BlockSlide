"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { KIND_LABEL, TX_HASH_RE, type CampaignPayout } from "../../../src/lib/campaignPayouts";

/**
 * Feedback bounty, X campaign and campus ambassador payouts. Nothing is sent from here: campus payouts are
 * added by hand (recipient, whole G$, note). Export the unpaid ones as a Safe batch CSV, run the batch in Safe,
 * then mark the selected payouts paid with the batch's transaction hash (one batch can cover several recipients).
 * The server checks on Celo that the transaction sent each one its G$ before anything is marked.
 */
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

async function authedFetch(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, cache: "no-store", headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
}

function saveBlob(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function CampaignPayoutsPanel({ token, onUnauthorized }: { token: string; onUnauthorized: () => void }) {
  const [items, setItems] = useState<CampaignPayout[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [txHash, setTxHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [campus, setCampus] = useState({ payTo: "", amountG: "", note: "" });

  const load = useCallback(async () => {
    const res = await authedFetch("/api/admin/campaign-payouts?status=all", token).catch(() => null);
    if (res?.status === 401) return onUnauthorized();
    if (!res?.ok) { setMessage({ kind: "error", text: "Couldn't load campaign payouts." }); return; }
    const body = (await res.json()) as { items: CampaignPayout[] };
    setItems(body.items);
  }, [token, onUnauthorized]);

  useEffect(() => { void load(); }, [load]);

  const pending = useMemo(() => (items ?? []).filter((p) => p.status === "pending"), [items]);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pendingTotal = pending.reduce((n, p) => n + p.amountG, 0);

  const exportSafe = async () => {
    const res = await authedFetch("/api/admin/campaign-payouts?format=safe-csv", token).catch(() => null);
    if (res?.status === 401) return onUnauthorized();
    if (!res?.ok) { setMessage({ kind: "error", text: "Couldn't export the Safe CSV." }); return; }
    saveBlob(await res.text(), "campaign-payouts-safe.csv");
  };

  const addCampus = async () => {
    setMessage(null);
    setBusy(true);
    const res = await authedFetch("/api/admin/campaign-payouts", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", payTo: campus.payTo.trim(), amountG: Number(campus.amountG), note: campus.note }),
    }).catch(() => null);
    setBusy(false);
    if (res?.status === 401) return onUnauthorized();
    const body = (await res?.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (res?.ok && body.ok) {
      setMessage({ kind: "ok", text: "Campus payout added as pending. Export it in the Safe CSV, then mark it paid with the batch's transaction hash." });
      setCampus({ payTo: "", amountG: "", note: "" });
      void load();
      return;
    }
    setMessage({ kind: "error", text: body.error ?? "Couldn't add that payout." });
  };

  const markPaid = async () => {
    setMessage(null);
    if (!TX_HASH_RE.test(txHash.trim())) { setMessage({ kind: "error", text: "Enter the transaction hash (0x + 64 hex characters)." }); return; }
    if (!selected.size) { setMessage({ kind: "error", text: "Select the payouts this transaction paid." }); return; }
    setBusy(true);
    const res = await authedFetch("/api/admin/campaign-payouts", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txHash: txHash.trim(), ids: [...selected] }),
    }).catch(() => null);
    setBusy(false);
    if (res?.status === 401) return onUnauthorized();
    const body = (await res?.json().catch(() => ({}))) as { ok?: boolean; marked?: number; error?: string; failures?: Array<{ payTo: string; amountG: number; paidG: number }> };
    if (res?.ok && body.ok) {
      setMessage({ kind: "ok", text: `Marked ${body.marked} paid.` });
      setSelected(new Set());
      setTxHash("");
      void load();
      return;
    }
    const detail = body.failures?.map((f) => `${short(f.payTo)} got ${f.paidG} of ${f.amountG} G$`).join("; ");
    setMessage({ kind: "error", text: [body.error ?? "Couldn't mark them paid.", detail].filter(Boolean).join(" ") });
  };

  return (
    <section className="admin__section" aria-label="Campaign payouts">
      <h2 className="admin__h2">Campaign and campus payouts</h2>
      <p className="admin__meta">{pending.length} unpaid · {pendingTotal.toLocaleString("en-US")} G$ to send</p>
      <div className="admin__row">
        <button type="button" className="btn btn--xs" onClick={exportSafe} disabled={!pending.length}>Export unpaid as Safe CSV</button>
      </div>
      {items === null ? <p className="admin__meta">Loading…</p> : (
        <table className="admin__table">
          <thead><tr><th scope="col"><span className="admin__sr">Select</span></th><th scope="col">Type</th><th scope="col">Wallet</th><th scope="col">G$</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {items.map((p) => (
              <tr key={p.id}>
                <td>{p.status === "pending" && <input type="checkbox" aria-label={`Select ${KIND_LABEL[p.kind]} ${short(p.payTo)}`} checked={selected.has(p.id)} onChange={() => toggle(p.id)} />}</td>
                <td>{KIND_LABEL[p.kind]}{p.note && <span className="admin__meta"> · {p.note}</span>}</td>
                <td title={p.payTo}>{short(p.payTo)}</td>
                <td>{p.amountG.toLocaleString("en-US")}</td>
                <td>{p.status === "paid" ? `Paid ${p.txHash ? short(p.txHash) : ""}` : "Pending"}</td>
              </tr>
            ))}
            {!items.length && <tr><td colSpan={5}>No campaign payouts yet.</td></tr>}
          </tbody>
        </table>
      )}
      <form className="admin__row" aria-label="Add a campus ambassador payout" onSubmit={(e) => { e.preventDefault(); void addCampus(); }}>
        <label className="admin__field">
          <span>Campus ambassador wallet</span>
          <input className="admin__input" value={campus.payTo} onChange={(e) => setCampus({ ...campus, payTo: e.target.value })} placeholder="0x…" spellCheck={false} />
        </label>
        <label className="admin__field">
          <span>G$</span>
          <input className="admin__input" inputMode="numeric" value={campus.amountG} onChange={(e) => setCampus({ ...campus, amountG: e.target.value.replace(/[^0-9]/g, "") })} />
        </label>
        <label className="admin__field">
          <span>Note</span>
          <input className="admin__input" value={campus.note} maxLength={200} onChange={(e) => setCampus({ ...campus, note: e.target.value })} placeholder="What it's for" />
        </label>
        <button type="submit" className="btn btn--xs" disabled={busy || !campus.payTo || !campus.amountG || !campus.note.trim()}>Add campus payout</button>
      </form>
      <div className="admin__row">
        <label className="admin__field">
          <span>Transaction hash of the Safe batch</span>
          <input className="admin__input" value={txHash} onChange={(e) => setTxHash(e.target.value)} placeholder="0x…" spellCheck={false} />
        </label>
        <button type="button" className="btn btn--xs btn--primary" onClick={markPaid} disabled={busy || !selected.size}>
          {busy ? "Checking on Celo…" : `Mark ${selected.size} paid`}
        </button>
      </div>
      {message && <p className={message.kind === "error" ? "admin__error" : "admin__ok"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p>}
    </section>
  );
}
