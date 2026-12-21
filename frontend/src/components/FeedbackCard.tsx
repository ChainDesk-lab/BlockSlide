"use client";

import { useState } from "react";
import { useFeedback, type FeedbackStatus, type SubmitState } from "../hooks/useFeedback";
import { endsCopy, opensCopy } from "../lib/campaignCopy";
import { MIN_ANSWER_CHARS } from "../lib/feedbackBounty";

/** Pure view: every state the profile card can show. */
export function FeedbackCardView({ status, submit, isOwn, verified, onSubmit }: {
  status: FeedbackStatus | null;
  submit: SubmitState;
  isOwn: boolean;
  verified: boolean;
  onSubmit: (answers: Record<string, string>) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  if (!isOwn) return null;
  const head = <h3 className="fb__title">Feedback</h3>;
  if (!status) return <section id="feedback" className="fb" aria-label="Feedback">{head}<p className="fb__note">Loading…</p></section>;

  const mine = status.mine;
  if (mine || submit.status === "sent") {
    const text = (() => {
      if (submit.status === "sent" && !mine) return "Thanks! Your feedback is in. We review it before any reward is queued.";
      switch (mine?.status) {
        case "pending": return "Thanks! Your feedback is in. We review it before any reward is queued.";
        case "approved": return mine.rewardG > 0
          ? `Approved as place ${mine.place}: ${mine.rewardG} G$ is queued for the next payout run.`
          : "Thanks, it's approved. The reward pool is finished, so there's no G$ for this one.";
        case "paid": return `Paid: ${mine.rewardG} G$ was sent to your wallet.`;
        case "rejected": return `Thanks for the feedback. It wasn't approved${mine.reason ? `: ${mine.reason}` : "."}`;
        default: return "Thank you for your feedback.";
      }
    })();
    return <section id="feedback" className="fb" aria-label="Feedback">{head}<p className="fb__note">{text}</p></section>;
  }
  if (status.submitted) {
    return <section id="feedback" className="fb" aria-label="Feedback">{head}<p className="fb__note">Thank you for your feedback.</p></section>;
  }
  if (!status.open) {
    const before = Date.now() < Date.parse(status.startsAt);
    return (
      <section id="feedback" className="fb" aria-label="Feedback">
        {head}
        <p className="fb__note">{before ? `${opensCopy(status.startsAt)}.` : "The feedback round has closed."}</p>
      </section>
    );
  }
  if (!verified) {
    return <section id="feedback" className="fb" aria-label="Feedback">{head}<p className="fb__note">Feedback is for verified GoodDollar players. Verify your identity to join.</p></section>;
  }

  const poolDone = status.rewardsLeft === 0;
  const sending = submit.status === "sending";
  const questions = status.questions;
  const canSend = questions.every((q) => !q.required || (answers[q.id] ?? "").trim().length >= MIN_ANSWER_CHARS) && !sending;
  return (
    <section id="feedback" className="fb" aria-label="Feedback">
      {head}
      <p className="fb__note">
        {poolDone ? "Rewards pool finished. Feedback is still welcome." : status.nextRewardG ? `Next reward: ${status.nextRewardG} G$. ${endsCopy(status.endsAt)}.` : `${endsCopy(status.endsAt)}.`}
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
            <span className="fb__hint">At least {MIN_ANSWER_CHARS} characters{q.required ? "" : " if you answer"}.</span>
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
