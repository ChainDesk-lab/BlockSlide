"use client";

import { useCallback, useEffect, useState } from "react";
import type { XEntry } from "../../../src/lib/xCampaignStore";
import { AddressChip, Alert, EmptyState, Pill, Section, type PillTone } from "./AdminUI";

/**
 * X campaign entries: the post link, the screenshot (fetched through the admin route, never a public URL),
 * and Approve / Reject. Approve creates a pending payout; reject needs a reason the player will see.
 */
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

const STATUS: Record<string, { tone: PillTone; text: string }> = {
  pending: { tone: "pending", text: "Pending" },
  approved: { tone: "approved", text: "Approved" },
  rejected: { tone: "rejected", text: "Rejected" },
};

function Screenshot({ token, wallet }: { token: string; wallet: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    void fetch(`/api/xcampaign/screenshot?wallet=${wallet}`, { cache: "no-store", headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => { if (b && !cancelled) { objectUrl = URL.createObjectURL(b); setUrl(objectUrl); } });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [token, wallet]);
  if (!url) return <span className="adm-cell-sub">No screenshot</span>;
  return <img className="admin__shot" src={url} alt={`Screenshot from ${short(wallet)}`} width={160} />;
}

export function XCampaignAdminPanel({ token, onUnauthorized }: { token: string; onUnauthorized: () => void }) {
  const [entries, setEntries] = useState<XEntry[] | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/xcampaign", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (res?.status === 401) return onUnauthorized();
    if (!res?.ok) { setMessage({ kind: "error", text: "Couldn't load X campaign entries." }); return; }
    setEntries(((await res.json()) as { entries: XEntry[] }).entries);
  }, [token, onUnauthorized]);
  useEffect(() => { void load(); }, [load]);

  const decide = async (wallet: string, decision: "approve" | "reject") => {
    setMessage(null);
    const reason = reasons[wallet]?.trim();
    if (decision === "reject" && !reason) { setMessage({ kind: "error", text: "Give a reason. The player sees it." }); return; }
    const res = await fetch("/api/admin/xcampaign", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ wallet, decision, reason }),
    }).catch(() => null);
    if (res?.status === 401) return onUnauthorized();
    const body = (await res?.json().catch(() => ({}))) as { error?: string };
    if (!res?.ok) { setMessage({ kind: "error", text: body.error ?? "Couldn't save that decision." }); return; }
    setMessage({ kind: "ok", text: decision === "approve" ? "Approved. A pending payout was created." : "Rejected. The player can send a new post." });
    void load();
  };

  const waiting = entries ? entries.filter((e) => e.status === "pending").length : null;

  return (
    <Section
      id="x-campaign"
      title="X campaign"
      description={waiting === null ? "Loading…" : `${waiting} waiting for review. Approve creates a pending payout; a rejection needs a reason the player sees.`}
    >
      {message && <Alert tone={message.kind === "error" ? "error" : "ok"}><p>{message.text}</p></Alert>}
      {!entries ? null : !entries.length ? (
        <EmptyState>No X entries yet.</EmptyState>
      ) : (
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">Wallet</th>
                <th scope="col">Post</th>
                <th scope="col">Screenshot</th>
                <th scope="col">Status</th>
                <th scope="col">Decision</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.wallet}>
                  <td><AddressChip address={e.wallet} /></td>
                  <td><a className="adm-tx" href={e.postUrl} target="_blank" rel="noopener noreferrer">Open post ↗</a></td>
                  <td><Screenshot token={token} wallet={e.wallet} /></td>
                  <td>
                    <Pill tone={STATUS[e.status]?.tone ?? "neutral"}>{STATUS[e.status]?.text ?? e.status}</Pill>
                    {e.reason && <span className="adm-cell-sub">{e.reason}</span>}
                  </td>
                  <td>
                    {e.status === "pending" && (
                      <div className="adm-decide">
                        <div className="adm-btn-row">
                          <button type="button" className="admin__btn" onClick={() => decide(e.wallet, "approve")}>Approve</button>
                          <button type="button" className="admin__ghost" onClick={() => decide(e.wallet, "reject")}>Reject</button>
                        </div>
                        <input
                          className="admin__input"
                          aria-label={`Reason if rejected, for ${short(e.wallet)}`}
                          placeholder="Reason if rejected"
                          value={reasons[e.wallet] ?? ""}
                          maxLength={200}
                          onChange={(ev) => setReasons((r) => ({ ...r, [e.wallet]: ev.target.value }))}
                        />
                      </div>
                    )}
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
