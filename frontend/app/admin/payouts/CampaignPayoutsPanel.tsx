"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { type CampaignPayout } from "../../../src/lib/campaignPayouts";
import { canMarkPaid, markPaidLabel, payoutLabel, selectionState, toggleAll } from "../../../src/lib/adminModel";
import { AddressChip, Alert, EmptyState, Money, Pill, Section, TxLink, formatG } from "./AdminUI";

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
    // Forget selections that are no longer unpaid (paid elsewhere, or the list changed).
    setSelected((s) => {
      const open = new Set(body.items.filter((p) => p.status === "pending").map((p) => p.id));
      return new Set([...s].filter((id) => open.has(id)));
    });
  }, [token, onUnauthorized]);

  useEffect(() => { void load(); }, [load]);

  const list = items ?? [];
  const sel = useMemo(() => selectionState(list, selected), [list, selected]);
  const pending = list.filter((p) => p.status === "pending");
  const pendingTotal = pending.reduce((n, p) => n + p.amountG, 0);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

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
    if (!canMarkPaid(selected.size, txHash)) {
      setMessage({ kind: "error", text: selected.size ? "Enter the transaction hash (0x + 64 hex characters)." : "Select the payouts this transaction paid." });
      return;
    }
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

  const hasUnpaid = sel.selectable.length > 0;
  const addForm = (
    <details className="card adm-details adm-collapsible">
      <summary>Add campus payout</summary>
      <form
        className="adm-form adm-collapsible__form"
        aria-label="Add a campus ambassador payout"
        onSubmit={(e) => { e.preventDefault(); void addCampus(); }}
      >
        <label>
          Campus ambassador wallet
          <input className="admin__input" value={campus.payTo} onChange={(e) => setCampus({ ...campus, payTo: e.target.value })} placeholder="0x…" spellCheck={false} />
        </label>
        <label>
          G$
          <input className="admin__input" inputMode="numeric" value={campus.amountG} onChange={(e) => setCampus({ ...campus, amountG: e.target.value.replace(/[^0-9]/g, "") })} />
        </label>
        <label>
          Note
          <input className="admin__input" value={campus.note} maxLength={200} onChange={(e) => setCampus({ ...campus, note: e.target.value })} placeholder="What it's for" />
        </label>
        <div className="adm-form__wide">
          <button type="submit" className="admin__btn" disabled={busy || !campus.payTo || !campus.amountG || !campus.note.trim()}>Add campus payout</button>
        </div>
      </form>
    </details>
  );

  return (
    <Section
      id="campaign"
      title="Campaign and campus payouts"
      description={`${pending.length} unpaid · ${formatG(pendingTotal)} G$ to send. Export unpaid as a Safe batch, then mark them paid with the batch's transaction hash.`}
      actions={
        <button type="button" className="admin__ghost" onClick={exportSafe} disabled={!pending.length}>Export unpaid as Safe CSV</button>
      }
    >
      {items === null ? (
        <p className="admin__hint">Loading…</p>
      ) : !list.length ? (
        <EmptyState>No campaign payouts yet.</EmptyState>
      ) : (
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                {hasUnpaid && (
                  <th scope="col" className="adm-check">
                    <input
                      type="checkbox"
                      aria-label="Select all unpaid payouts"
                      checked={sel.allSelected}
                      ref={(el) => { if (el) el.indeterminate = sel.someSelected; }}
                      onChange={() => setSelected(toggleAll(list, selected))}
                    />
                  </th>
                )}
                <th scope="col">Type</th>
                <th scope="col">Wallet</th>
                <th scope="col" className="adm-num">G$</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.map((p) => {
                const label = payoutLabel(p);
                return (
                  <tr key={p.id}>
                    {hasUnpaid && (
                      <td className="adm-check">
                        {p.status === "pending" && (
                          <input
                            type="checkbox"
                            aria-label={`Select ${label.type} ${short(p.payTo)}`}
                            checked={selected.has(p.id)}
                            onChange={() => toggle(p.id)}
                          />
                        )}
                      </td>
                    )}
                    <td>
                      {label.type}
                      {label.note && <span className="adm-cell-sub">{label.note}</span>}
                    </td>
                    <td><AddressChip address={p.payTo} /></td>
                    <td className="adm-num"><Money value={p.amountG} /></td>
                    <td>
                      {p.status === "paid"
                        ? <><Pill tone="paid">Paid</Pill>{p.txHash && <span className="adm-cell-sub"><TxLink hash={p.txHash} /></span>}</>
                        : <Pill tone="pending">Pending</Pill>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {hasUnpaid && (
        <div className="adm-form adm-form--batch">
          <label>
            Transaction hash of the Safe batch
            <input className="admin__input" value={txHash} onChange={(e) => setTxHash(e.target.value)} placeholder="0x…" spellCheck={false} />
          </label>
          <button
            type="button"
            className="admin__btn"
            onClick={markPaid}
            disabled={busy || !canMarkPaid(selected.size, txHash)}
          >
            {busy ? "Checking on Celo…" : markPaidLabel(selected.size)}
          </button>
        </div>
      )}
      {message && <Alert tone={message.kind === "error" ? "error" : "ok"}><p>{message.text}</p></Alert>}

      {addForm}
    </Section>
  );
}

