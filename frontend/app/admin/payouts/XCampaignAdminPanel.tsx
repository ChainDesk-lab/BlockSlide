"use client";

import { useCallback, useEffect, useState } from "react";
import type { XEntry } from "../../../src/lib/xCampaignStore";

/**
 * X campaign entries: the post link, the screenshot (fetched through the admin route, never a public URL),
 * and Approve / Reject. Approve creates a pending payout; reject needs a reason the player will see.
 */
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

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
  if (!url) return <span className="admin__meta">Screenshot unavailable</span>;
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

  return (
    <section className="admin__section" aria-label="X campaign entries">
      <h2 className="admin__h2">X campaign entries</h2>
      <p className="admin__meta">{entries ? `${entries.filter((e) => e.status === "pending").length} waiting for review` : "Loading…"}</p>
      {message && <p className={message.kind === "error" ? "admin__error" : "admin__ok"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p>}
      {entries && (
        <div className="admin__scroll">
          <table className="admin__table">
            <thead><tr><th scope="col">Wallet</th><th scope="col">Post</th><th scope="col">Screenshot</th><th scope="col">Status</th><th scope="col">Decide</th></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.wallet}>
                  <td title={e.wallet}>{short(e.wallet)}</td>
                  <td><a href={e.postUrl} target="_blank" rel="noopener noreferrer">Open post</a></td>
                  <td><Screenshot token={token} wallet={e.wallet} /></td>
                  <td>{e.status}{e.reason ? ` (${e.reason})` : ""}</td>
                  <td>
                    {e.status === "pending" && (
                      <div className="admin__row">
                        <button type="button" className="btn btn--xs btn--primary" onClick={() => decide(e.wallet, "approve")}>Approve</button>
                        <label className="admin__field">
                          <span>Reason if rejected</span>
                          <input className="admin__input" value={reasons[e.wallet] ?? ""} maxLength={200} onChange={(ev) => setReasons((r) => ({ ...r, [e.wallet]: ev.target.value }))} />
                        </label>
                        <button type="button" className="btn btn--xs" onClick={() => decide(e.wallet, "reject")}>Reject</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {!entries.length && <tr><td colSpan={5}>No entries yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
