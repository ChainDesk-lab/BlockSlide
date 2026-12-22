"use client";

import { useState } from "react";
import { useFeedback, type FeedbackStatus, type SubmitState } from "../hooks/useFeedback";
import { endsCopy, opensCopy } from "../lib/campaignCopy";
import { checkAnswers } from "../lib/feedbackBounty";
import type { FeedbackQuestion } from "../config/campaigns";
import { previewOpensCopy, previewStatus } from "../lib/feedbackPreview";

/** The picks after toggling `o`. An exclusive option clears the others, and any other option clears it. */
export function nextMulti(picked: string[], o: string, q: { exclusive?: string }): string[] {
  if (picked.includes(o)) return picked.filter((x) => x !== o);
  if (q.exclusive && o === q.exclusive) return [o];
  return [...picked.filter((x) => x !== q.exclusive), o];
}

/** One question, drawn for its kind: text, one choice, several choices, or a number scale. */
function QuestionField({ q, value, onChange }: { q: FeedbackQuestion; value: unknown; onChange: (v: unknown) => void }) {
  const name = `fb-${q.id}`;
  if (q.kind === "text") {
    return (
      <label className="fb__field">
        <span className="fb__label">{q.label}</span>
        <textarea
          className="fb__input"
          rows={2}
          maxLength={q.maxLength}
          required={q.required}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className="fb__hint">At least {q.minLength} characters{q.required ? "" : " if you answer"}.</span>
      </label>
    );
  }
  if (q.kind === "single") {
    return (
      <fieldset className="fb__field fb__choices">
        <legend className="fb__label">{q.label}</legend>
        {q.options.map((o) => (
          <label key={o} className="fb__choice">
            <input type="radio" name={name} value={o} checked={value === o} required={q.required} onChange={() => onChange(o)} />
            <span>{o}</span>
          </label>
        ))}
      </fieldset>
    );
  }
  if (q.kind === "multi") {
    const picked = Array.isArray(value) ? (value as string[]) : [];
    return (
      <fieldset className="fb__field fb__choices">
        <legend className="fb__label">{q.label}</legend>
        {q.options.map((o) => {
          const on = picked.includes(o);
          const full = !on && picked.length >= q.max;
          return (
            <label key={o} className="fb__choice">
              <input
                type="checkbox"
                value={o}
                checked={on}
                disabled={full}
                onChange={() => onChange(nextMulti(picked, o, q))}
              />
              <span>{o}</span>
            </label>
          );
        })}
        <span className="fb__hint">Pick up to {q.max}{picked.length ? ` (${picked.length} picked)` : ""}.</span>
      </fieldset>
    );
  }
  const steps = Array.from({ length: q.max - q.min + 1 }, (_, i) => q.min + i);
  return (
    <fieldset className="fb__field fb__choices">
      <legend className="fb__label">{q.label}</legend>
      <div className="fb__scale">
        {steps.map((n) => (
          <label key={n} className="fb__scale-step">
            <input type="radio" name={name} value={n} checked={value === n} required={q.required} onChange={() => onChange(n)} />
            <span>{n}</span>
          </label>
        ))}
      </div>
      {(q.lowLabel || q.highLabel) && <span className="fb__hint">{q.lowLabel ?? ""}{q.lowLabel && q.highLabel ? " to " : ""}{q.highLabel ?? ""}</span>}
    </fieldset>
  );
}

/** Pure view: every state the profile card can show. */
export function FeedbackCardView({ status: given, submit, isOwn, verified, onSubmit, preview = false }: {
  status: FeedbackStatus | null;
  submit: SubmitState;
  isOwn: boolean;
  verified: boolean;
  onSubmit: (answers: Record<string, unknown>) => void;
  /** Admin preview: the full form before the round opens. Submit stays disabled. */
  preview?: boolean;
}) {
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  if (!isOwn && !preview) return null;
  const head = <h3 className="fb__title">Feedback</h3>;
  if (preview) return <FeedbackPreviewForm head={head} status={given ?? previewStatus()} answers={answers} setAnswers={setAnswers} />;
  const status = given;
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
  const canSend = checkAnswers(questions, answers).ok && !sending;
  return (
    <section id="feedback" className="fb" aria-label="Feedback">
      {head}
      <p className="fb__note">
        {poolDone ? "Rewards pool finished. Feedback is still welcome." : status.nextRewardG ? `Next reward: ${status.nextRewardG} G$. ${endsCopy(status.endsAt)}.` : `${endsCopy(status.endsAt)}.`}
      </p>
      <form className="fb__form" onSubmit={(e) => { e.preventDefault(); if (canSend) onSubmit(answers); }}>
        {questions.map((q) => (
          <QuestionField key={q.id} q={q} value={answers[q.id]} onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))} />
        ))}
        {submit.status === "error" && <p className="fb__error" role="alert">{submit.message}</p>}
        <button type="submit" className="btn btn--primary fb__send" disabled={!canSend}>{sending ? "Sending…" : "Send feedback"}</button>
      </form>
    </section>
  );
}

/** The form, for an admin previewing it before it opens. Nothing can be sent from here. */
function FeedbackPreviewForm({ head, status, answers, setAnswers }: {
  head: React.ReactNode;
  status: FeedbackStatus;
  answers: Record<string, unknown>;
  setAnswers: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
}) {
  return (
    <section id="feedback" className="fb" aria-label="Feedback">
      {head}
      <p className="fb__note fb__preview-note">{previewOpensCopy(status.startsAt)}. Nothing you enter here is sent.</p>
      <form className="fb__form" onSubmit={(e) => e.preventDefault()}>
        {status.questions.map((q) => (
          <QuestionField key={q.id} q={q} value={answers[q.id]} onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))} />
        ))}
        <button type="submit" className="btn btn--primary fb__send" disabled>Send feedback</button>
      </form>
    </section>
  );
}

/** Stateful card for the profile: loads the campaign and sends the signed feedback. */
export default function FeedbackCard({ address, isOwn, verified, preview = false }: { address: string | undefined; isOwn: boolean; verified: boolean; preview?: boolean }) {
  const { status, loading, submit, state } = useFeedback(isOwn ? address : undefined);
  if (!isOwn && !preview) return null;
  if (!preview && loading && !status) return <section id="feedback" className="fb" aria-label="Feedback"><h3 className="fb__title">Feedback</h3><p className="fb__note">Loading…</p></section>;
  return <FeedbackCardView status={status} submit={state} isOwn={isOwn} verified={verified} onSubmit={(a) => void submit(a)} preview={preview} />;
}
