"use client";

import { useState } from "react";
import { useXCampaign, type XStatus, type XSubmitState } from "../hooks/useXCampaign";
import { X_CAMPAIGN } from "../config/campaigns";

const MAX_MB = X_CAMPAIGN.maxBytes / (1024 * 1024);

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " WAT";

/** Pure view of every state the card shows. */
export function XCampaignCardView({ status, submit, isOwn, verified, onSubmit }: {
  status: XStatus | null;
  submit: XSubmitState;
  isOwn: boolean;
  verified: boolean;
  onSubmit: (postUrl: string, file: File) => void;
}) {
  const [postUrl, setPostUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  if (!isOwn) return null;
  const head = <h3 className="fb__title">X campaign</h3>;
  if (!status) return <section id="x-campaign" className="fb" aria-label="X campaign">{head}<p className="fb__note">Loading…</p></section>;

  if (status.mine) {
    const m = status.mine;
    const text = {
      pending: "Received. We'll check your post and screenshot.",
      approved: `Approved: ${status.rewardG} G$ is queued and will be paid in the next payout run.`,
      paid: `Paid: ${status.rewardG} G$ was sent to your wallet.`,
      rejected: `Not approved${m.reason ? `: ${m.reason}` : "."} You can send a new post.`,
    }[m.status];
    if (m.status !== "rejected") {
      return <section id="x-campaign" className="fb" aria-label="X campaign">{head}<p className="fb__note">{text}</p><p className="fb__note"><a href={m.postUrl} target="_blank" rel="noopener noreferrer">Your post</a></p></section>;
    }
    // Rejected: the reason is shown above the form, which lets them send again.
  }
  const rejectedNote = status.mine?.status === "rejected"
    ? <p className="fb__note">Not approved{status.mine.reason ? `: ${status.mine.reason}` : "."} You can send a new post.</p>
    : null;

  if (!status.open) {
    const before = Date.now() < Date.parse(status.startsAt);
    return <section id="x-campaign" className="fb" aria-label="X campaign">{head}<p className="fb__note">{before ? `The X campaign opens ${when(status.startsAt)}.` : "The X campaign has closed."}</p></section>;
  }
  if (status.slotsLeft === 0) {
    return <section id="x-campaign" className="fb" aria-label="X campaign">{head}<p className="fb__note">The X campaign pool is used up.</p></section>;
  }
  if (!verified) {
    return <section id="x-campaign" className="fb" aria-label="X campaign">{head}<p className="fb__note">The X campaign is for verified GoodDollar players.</p></section>;
  }

  const sending = submit.status === "sending";
  const sent = submit.status === "sent";
  const errorText = localError ?? (submit.status === "error" ? submit.message : null);
  return (
    <section id="x-campaign" className="fb" aria-label="X campaign">
      {head}
      <p className="fb__note">Post about BlockSlide on X, then send the link and a screenshot. {status.rewardG} G$ for an approved post.{status.slotsLeft !== null ? ` ${status.slotsLeft} left.` : ""}</p>
      {rejectedNote}
      {sent && <p className="fb__note">Received. We'll check your post and screenshot.</p>}
      <form className="fb__form" onSubmit={(e) => {
        e.preventDefault();
        setLocalError(null);
        if (!postUrl.trim()) { setLocalError("Paste the link to your X post."); return; }
        if (!file) { setLocalError("Add a screenshot of your post."); return; }
        if (file.size > X_CAMPAIGN.maxBytes) { setLocalError(`The screenshot is over ${MAX_MB} MB. Choose a smaller image.`); return; }
        if (!/^image\/(png|jpeg)$/.test(file.type)) { setLocalError("The screenshot must be a PNG or JPEG image."); return; }
        onSubmit(postUrl.trim(), file);
      }}>
        <label className="fb__field">
          <span className="fb__label">Link to your X post</span>
          <input className="fb__input" type="url" inputMode="url" placeholder="https://x.com/you/status/…" value={postUrl} onChange={(e) => setPostUrl(e.target.value)} />
        </label>
        <label className="fb__field">
          <span className="fb__label">Screenshot (PNG or JPEG, up to {MAX_MB} MB)</span>
          <input type="file" accept="image/png,image/jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        {errorText && <p className="fb__error" role="alert">{errorText}</p>}
        <button type="submit" className="btn btn--primary fb__send" disabled={sending}>{sending ? "Sending…" : "Send entry"}</button>
      </form>
    </section>
  );
}

/** Stateful card for the profile: loads the campaign and sends the signed entry. */
export default function XCampaignCard({ address, isOwn, verified }: { address: string | undefined; isOwn: boolean; verified: boolean }) {
  const { status, loading, submit, state } = useXCampaign(isOwn ? address : undefined);
  if (!isOwn) return null;
  if (loading && !status) return <section id="x-campaign" className="fb" aria-label="X campaign"><h3 className="fb__title">X campaign</h3><p className="fb__note">Loading…</p></section>;
  return <XCampaignCardView status={status} submit={state} isOwn={isOwn} verified={verified} onSubmit={(u, f) => void submit(u, f)} />;
}
