"use client";

import { useState } from "react";
import { useFeedback, type FeedbackStatus, type SubmitState } from "../hooks/useFeedback";

/** Pure view: every state the profile card can show. */
export function FeedbackCardView({ status, submit, isOwn, verified, onSubmit }: {
  status: FeedbackStatus | null;
  submit: SubmitState;
  isOwn: boolean;
  verified: boolean;
  onSubmit: (answers: Record<string, string>) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const head = <h3 className="fb__title">Feedback</h3>;
  if (!isOwn) return null;
  if (!status) return <section id="feedback" className="fb" aria-label="Feedback">{head}<p className="fb__note">Loading…</p></section>;

  const start = new Date(status.startsAt);
  const end = new Date(status.endsAt);
  const when = (d: Date) => d.toLocaleString("en-GB", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " WAT";

  if (submit.status === "sent" || status.submitted) {
    return (
      <section id="feedback" className="fb" aria-label="Feedback">
        {head}
        <p className="fb__note">{submit.status === "sent" && submit.rewardG > 0 ? `Thanks! ${submit.rewardG} G$ is queued and will be paid to your wallet in the next payout run.` : "Thank you for your feedback."}</p>
      </section>
    );
  }
  if (!status.open) {
    const before = Date.now() < start.getTime();
    return (
      <section id="feedback" className="fb" aria-label="Feedback">
        {head}
        <p className="fb__note">{before ? `Feedback opens ${when(start)}.` : "The feedback round has closed."}</p>
      </section>
    );
  }
  if (!verified) {
    return (
      <section id="feedback" className="fb" aria-label="Feedback">
        {head}
        <p className="fb__note">Feedback is for verified GoodDollar players. Verify your identity to join.</p>
      </section>
    );
  }

  const poolDone = status.rewardsLeft === 0;
  const sending = submit.status === "sending";
  const questions = status.questions;
  const canSend = questions.every((q) => !q.required || (answers[q.id] ?? "").trim().length > 0) && !sending;
  return (
    <section id="feedback" className="fb" aria-label="Feedback">
      {head}
      <p className="fb__note">
        {poolDone ? "Rewards pool finished. Feedback is still welcome." : status.nextRewardG ? `Next reward: ${status.nextRewardG} G$. Ends ${when(end)}.` : `Ends ${when(end)}.`}
      </p>
      <form className="fb__form" onSubmit={(e) => { e.preventDefault(); if (canSend) onSubmit(answers); }}>
        {questions.map((q) => (
          <label key={q.id} className="fb__field">
            <span className="fb__label">{q.label}</span>
            <textarea
              className="fb__input"
              rows={2}
              maxLength={q.maxLength}
              required={q.required}
              value={answers[q.id] ?? ""}
              onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
            />
          </label>
        ))}
        {submit.status === "error" && <p className="fb__error" role="alert">{submit.message}</p>}
        <button type="submit" className="btn btn--primary fb__send" disabled={!canSend}>{sending ? "Sending…" : "Send feedback"}</button>
      </form>
    </section>
  );
}

/** Stateful card for the profile: loads the campaign and sends the signed feedback. */
export default function FeedbackCard({ address, isOwn, verified }: { address: string | undefined; isOwn: boolean; verified: boolean }) {
  const { status, loading, submit, state } = useFeedback(isOwn ? address : undefined);
  if (!isOwn) return null;
  if (loading && !status) return <section id="feedback" className="fb" aria-label="Feedback"><h3 className="fb__title">Feedback</h3><p className="fb__note">Loading…</p></section>;
  return <FeedbackCardView status={status} submit={state} isOwn={isOwn} verified={verified} onSubmit={(a) => void submit(a)} />;
}
