"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Pip from "./Pip";
import { CoinBurst } from "./FeelFx";
import {
  BoltIcon, CartIcon, ChainIcon, CheckCircleIcon, CoinIcon, FlameIcon, GamepadIcon, GiftIcon, GridIcon, HelpIcon,
  IdCardIcon, MoonIcon, RefreshIcon, ShieldIcon, SparkleIcon, TrophyIcon, UndoIcon, UserIcon, WalletIcon, XIcon,
} from "./icons";
import { useFeedback, type FeedbackStatus, type SubmitState } from "../hooks/useFeedback";
import { opensCopy } from "../lib/campaignCopy";
import { checkAnswers } from "../lib/feedbackBounty";
import { FEEDBACK_CAMPAIGN, type FeedbackQuestion } from "../config/campaigns";
import { previewOpensCopy, previewStatus } from "../lib/feedbackPreview";
import { OPTION_ICON, PLACEHOLDER, type FeedbackIconName } from "../lib/feedbackDisplay";
import {
  answerSummary, bonusPlacesLeft, canAdvance, clearDraft, defaultDraftStore, draftKey, loadDraft, pipLineFor,
  previewDraftKey, progressPct, reviewIndex, saveDraft, scoreHue, stepLabel, textCounter, type DraftStore,
} from "../lib/feedbackStepper";

/** The picks after toggling `o`. An exclusive option clears the others, and any other option clears it. */
export function nextMulti(picked: string[], o: string, q: { exclusive?: string }): string[] {
  if (picked.includes(o)) return picked.filter((x) => x !== o);
  if (q.exclusive && o === q.exclusive) return [o];
  return [...picked.filter((x) => x !== q.exclusive), o];
}

const ICONS: Record<FeedbackIconName, (p: { size: number }) => ReactNode> = {
  x: (p) => <XIcon size={p.size} />,
  chain: (p) => <ChainIcon size={p.size} />,
  coin: (p) => <CoinIcon size={p.size} />,
  wallet: (p) => <WalletIcon size={p.size} />,
  id: (p) => <IdCardIcon size={p.size} />,
  sparkle: (p) => <SparkleIcon size={p.size} />,
  flame: (p) => <FlameIcon size={p.size} />,
  bolt: (p) => <BoltIcon size={p.size} />,
  moon: (p) => <MoonIcon size={p.size} />,
  trophy: (p) => <TrophyIcon size={p.size} />,
  grid: (p) => <GridIcon size={p.size} />,
  user: (p) => <UserIcon size={p.size} />,
  gift: (p) => <GiftIcon size={p.size} />,
  refresh: (p) => <RefreshIcon size={p.size} />,
  cart: (p) => <CartIcon size={p.size} />,
  help: (p) => <HelpIcon size={p.size} />,
  check: (p) => <CheckCircleIcon size={p.size} />,
  undo: (p) => <UndoIcon size={p.size} />,
  shield: (p) => <ShieldIcon size={p.size} />,
  gamepad: (p) => <GamepadIcon size={p.size} />,
};

function OptionIcon({ label }: { label: string }) {
  const name = OPTION_ICON[label] ?? "sparkle";
  return <>{ICONS[name]({ size: 22 })}</>;
}

/** A soft brand-coloured header: Pip, the title, and the reward pills. */
function Hero({ mood, action = "idle", title, subtitle, children }: {
  mood: "cheer" | "focus" | "wow" | "soft";
  action?: "idle" | "reward";
  title: string;
  subtitle?: string;
  children?: ReactNode;
}) {
  return (
    <header className="fb-hero">
      <Pip mood={mood} action={action} size={72} className="fb-hero__pip" />
      <div className="fb-hero__text">
        <h3 className="fb-hero__title">{title}</h3>
        {subtitle && <p className="fb-hero__sub">{subtitle}</p>}
        {children}
      </div>
    </header>
  );
}

function RewardPills({ status }: { status: FeedbackStatus }) {
  const c = FEEDBACK_CAMPAIGN;
  const left = bonusPlacesLeft(status.count, c.firstCount);
  return (
    <div className="fb-pills">
      <span className="fb-pill fb-pill--brand">Earn {c.rewardG} G$</span>
      {(left === null || left > 0) && (
        <span className="fb-pill fb-pill--gold">
          First {c.firstCount} get {c.firstRewardG} G$
          {left !== null && <small>{left} of {c.firstCount} bonus places left</small>}
        </span>
      )}
    </div>
  );
}

/** Live "Starts in 2d 3h 4m" before the round opens. Renders nothing on the server, so no hydration mismatch. */
function Countdown({ to }: { to: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  if (now === null) return null;
  const ms = Date.parse(to) - now;
  if (ms <= 0) return null;
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return <p className="fb-countdown">Starts in {d > 0 ? `${d}d ` : ""}{h}h {m}m</p>;
}

/** One question, drawn for its kind. Choices are large tappable cards; the real inputs stay for keyboard and screen readers. */
function QuestionStep({ q, value, onChange }: { q: FeedbackQuestion; value: unknown; onChange: (v: unknown) => void }) {
  const name = `fb-${q.id}`;
  if (q.kind === "text") {
    const text = typeof value === "string" ? value : "";
    const c = textCounter(text, q);
    return (
      <div className="fb-q">
        <label className="fb-q__label" htmlFor={name}>{q.label}</label>
        <textarea
          id={name}
          className="fb-input"
          rows={4}
          maxLength={q.maxLength}
          placeholder={PLACEHOLDER[q.id]}
          value={text}
          onChange={(e) => onChange(e.target.value)}
        />
        <p className={`fb-counter${c.reached ? " is-ok" : ""}`} aria-live="polite">
          {c.optionalEmpty ? "Optional" : c.reached ? `${c.n} characters. Thanks!` : `${c.n} of ${q.minLength} characters`}
        </p>
      </div>
    );
  }
  if (q.kind === "single" || q.kind === "multi") {
    const multi = q.kind === "multi";
    const picked = multi ? (Array.isArray(value) ? (value as string[]) : []) : [];
    return (
      <fieldset className="fb-q">
        <legend className="fb-q__label">{q.label}</legend>
        <div className="fb-chips">
          {q.options.map((o) => {
            const on = multi ? picked.includes(o) : value === o;
            const full = multi && !on && picked.length >= q.max;
            return (
              <label key={o} className={`fb-chip${on ? " is-on" : ""}${full ? " is-full" : ""}`}>
                <input
                  className="fb-chip__input"
                  type={multi ? "checkbox" : "radio"}
                  name={name}
                  value={o}
                  checked={on}
                  disabled={full}
                  onChange={() => onChange(multi ? nextMulti(picked, o, q) : o)}
                />
                <span className="fb-chip__icon" aria-hidden="true"><OptionIcon label={o} /></span>
                <span className="fb-chip__text">{o}</span>
                {on && <span className="fb-chip__check" aria-hidden="true"><CheckCircleIcon size={20} /></span>}
              </label>
            );
          })}
        </div>
        {multi && <p className="fb-hint">{picked.length} of {q.max} picked</p>}
      </fieldset>
    );
  }
  // Scale. A short scale (Q5) is five equal steps; a long one (Q8) is pills coloured red to green.
  const steps = Array.from({ length: q.max - q.min + 1 }, (_, i) => q.min + i);
  const short = q.max - q.min <= 4;
  return (
    <fieldset className="fb-q">
      <legend className="fb-q__label">{q.label}</legend>
      <div className={short ? "fb-steps" : "fb-scores"}>
        {steps.map((n) => {
          const on = value === n;
          const style = short ? undefined : { "--score": `${scoreHue(n, q.min, q.max)}` } as CSSProperties;
          return (
            <label key={n} className={`${short ? "fb-step-btn" : "fb-score"}${on ? " is-on" : ""}`} style={style}>
              <input className="fb-chip__input" type="radio" name={name} value={n} checked={on} onChange={() => onChange(n)} />
              <span>{n}</span>
            </label>
          );
        })}
      </div>
      {(q.lowLabel || q.highLabel) && (
        <div className="fb-scale-labels" aria-hidden="true">
          <span>{q.lowLabel}</span>
          <span>{q.highLabel}</span>
        </div>
      )}
    </fieldset>
  );
}

/** The question step: progress, Pip's line, then the answer. Back and Next live in the sticky footer. */
function StepFlow({ status, answers, setAnswers, index, setIndex, dir, setDir, editing, setEditing, saved, submit, onSubmit, preview }: {
  status: FeedbackStatus;
  answers: Record<string, unknown>;
  setAnswers: (fn: (a: Record<string, unknown>) => Record<string, unknown>) => void;
  index: number;
  setIndex: (i: number) => void;
  dir: 1 | -1;
  setDir: (d: 1 | -1) => void;
  editing: boolean;
  setEditing: (e: boolean) => void;
  saved: boolean;
  submit: SubmitState;
  onSubmit: (answers: Record<string, unknown>) => void;
  preview: boolean;
}) {
  const questions = status.questions;
  const total = questions.length;
  const review = index >= reviewIndex(total);
  const q = review ? null : questions[index];
  const ok = q ? canAdvance(q, answers[q.id]) : true;
  const check = checkAnswers(questions, answers);
  const sending = submit.status === "sending";
  const canSend = !preview && check.ok && !sending;
  const pip = pipLineFor(index, total);
  const go = (n: number) => {
    setDir(n >= index ? 1 : -1);
    setIndex(n);
  };
  // After Edit from the review, Next goes back to the review instead of the next question.
  const next = () => {
    if (editing) {
      setEditing(false);
      go(reviewIndex(total));
      return;
    }
    go(index + 1);
  };
  const edit = (i: number) => {
    setEditing(true);
    go(i);
  };
  const rewardLine = status.rewardsLeft === 0
    ? "The reward pool is finished. Feedback is still welcome."
    : status.nextRewardG ? `Earn ${status.nextRewardG} G$` : "";

  return (
    <>
      <Hero mood="cheer" title="Help shape BlockSlide" subtitle="9 quick questions, about 3 minutes">
        <RewardPills status={status} />
      </Hero>
      {preview && <p className="fb__preview-note">{previewOpensCopy(status.startsAt)}. Nothing you enter here is sent.</p>}

      <div className="fb-progress">
        <div className="fb-progress__meta"><span>{stepLabel(index, total)}</span></div>
        <div className="fb-progress__track" role="progressbar" aria-label="Feedback progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progressPct(index, total))}>
          <div className="fb-progress__fill" style={{ width: `${progressPct(index, total)}%` }} />
        </div>
      </div>

      {pip && (
        <p className="fb-pipline" role="status">
          <Pip mood="cheer" size={30} />
          <span>{pip}</span>
        </p>
      )}

      <div key={index} className={`fb-step${dir < 0 ? " fb-step--back" : ""}`}>
        {q && <QuestionStep q={q} value={answers[q.id]} onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))} />}
        {review && (
          <div className="fb-review">
            <h4 className="fb-review__title">Check your answers</h4>
            <ul className="fb-review__list">
              {questions.map((item, i) => {
                const summary = answerSummary(item, answers[item.id]);
                return (
                  <li key={item.id} className="fb-review__item">
                    <div className="fb-review__text">
                      <span className="fb-review__q">{item.label}</span>
                      <span className={`fb-review__a${summary ? "" : " is-skipped"}`}>{summary || "Skipped"}</span>
                    </div>
                    <button type="button" className="fb-edit" onClick={() => edit(i)} aria-label={`Edit: ${item.label}`}>Edit</button>
                  </li>
                );
              })}
            </ul>
            {submit.status === "error" && <p className="fb__error" role="alert">{submit.message}</p>}
            <button type="button" className="btn btn--primary fb-send" disabled={!canSend} onClick={() => onSubmit(answers)}>
              <span>{sending ? "Sending…" : "Send feedback"}</span>
              {rewardLine && <small>{rewardLine}</small>}
            </button>
            {preview && <p className="fb-hint">Preview only: sending is turned off here.</p>}
          </div>
        )}
      </div>

      <div className="fb-foot">
        <p className={`fb-saved${saved ? " is-on" : ""}`} role="status" aria-live="polite">{saved ? "Progress saved" : ""}</p>
        <nav className="fb-nav" aria-label="Feedback steps">
          {index > 0 ? <button type="button" className="btn btn--ghost" onClick={() => go(index - 1)}>Back</button> : <span />}
          {!review && (
            <button type="button" className="btn btn--primary" disabled={!ok} onClick={next}>
              {editing ? "Next" : index === total - 1 ? "Review" : "Next"}
            </button>
          )}
        </nav>
      </div>
    </>
  );
}

/** Shown after the player sends: Pip celebrates, then a share button for the X campaign. */
function Done({ status }: { status: FeedbackStatus }) {
  const mine = status.mine;
  if (mine) {
    const text = (() => {
      switch (mine.status) {
        case "pending": return "Thanks! Your feedback is in. We review it before any reward is queued.";
        case "approved": return mine.rewardG > 0
          ? `Approved as place ${mine.place}: ${mine.rewardG} G$ is queued for the next payout run.`
          : "Thanks, it's approved. The reward pool is finished, so there's no G$ for this one.";
        case "paid": return `Paid: ${mine.rewardG} G$ was sent to your wallet.`;
        case "rejected": return `Thanks for the feedback. It wasn't approved${mine.reason ? `: ${mine.reason}` : "."}`;
        default: return "Thank you for your feedback.";
      }
    })();
    return (
      <section id="feedback" className="fb" aria-label="Feedback">
        <Hero mood="cheer" title="Thanks for the feedback" subtitle={text} />
      </section>
    );
  }
  const share = () => {
    const text = "I just gave BlockSlide feedback and earned a reward. Play at blockslide.app";
    window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  };
  return (
    <section id="feedback" className="fb" aria-label="Feedback">
      <div className="fb-done">
        <div className="fb-done__pip">
          <CoinBurst count={8} />
          <Pip mood="cheer" action="reward" size={120} />
        </div>
        <h3 className="fb-done__title">Thank you!</h3>
        <p className="fb-done__text">We review every answer. Your reward is queued once approved.</p>
        <button type="button" className="btn btn--ghost fb-done__share" onClick={share}>
          <XIcon size={16} /> Share on X
        </button>
      </div>
    </section>
  );
}

/** Before the round opens: an inviting teaser, not a dead form. */
function Teaser({ status }: { status: FeedbackStatus }) {
  return (
    <section id="feedback" className="fb" aria-label="Feedback">
      <Hero mood="focus" title="Help shape BlockSlide" subtitle="9 quick questions, about 3 minutes">
        <RewardPills status={status} />
      </Hero>
      <p className="fb-teaser__when">{opensCopy(status.startsAt)}.</p>
      <Countdown to={status.startsAt} />
    </section>
  );
}

/** Pure view: every state the profile card can show. The answers and the step live here, above the steps. */
export function FeedbackCardView({ status: given, submit, isOwn, verified, onSubmit, preview = false, draftKey: key = null, store, initialStep, initialAnswers }: {
  status: FeedbackStatus | null;
  submit: SubmitState;
  isOwn: boolean;
  verified: boolean;
  onSubmit: (answers: Record<string, unknown>) => void;
  /** Preview: the full stepper before the round opens. Sending stays off; progress is still saved (under the preview key). */
  preview?: boolean;
  /** localStorage key for saved progress; null means no saving. */
  draftKey?: string | null;
  /** Storage to use; defaults to the browser's localStorage. Tests pass their own. */
  store?: DraftStore | null;
  /** Starting step and answers, for tests and the screenshots. */
  initialStep?: number;
  initialAnswers?: Record<string, unknown>;
}) {
  const [answers, setAnswers] = useState<Record<string, unknown>>(initialAnswers ?? {});
  const [index, setIndex] = useState(initialStep ?? 0);
  const [dir, setDir] = useState<1 | -1>(1);
  const [editing, setEditing] = useState(false);
  const [restored, setRestored] = useState(!key);
  const [saved, setSaved] = useState(false);
  const dirty = useRef(false);
  const storeOf = () => (store === undefined ? defaultDraftStore() : store);

  // Restore saved progress once the key is known (on load, on refresh, and when the page is opened again).
  useEffect(() => {
    if (!key) return;
    const draft = loadDraft(storeOf(), key, FEEDBACK_CAMPAIGN.questions);
    if (draft) {
      setAnswers(draft.answers);
      setIndex(draft.index);
    }
    setRestored(true);
    // storeOf is read once per key on purpose.
  }, [key]);

  // Save after each change the player made (not after the restore itself), and say so briefly.
  useEffect(() => {
    if (!key || !restored || !dirty.current) return;
    dirty.current = false;
    saveDraft(storeOf(), key, { index, answers });
    setSaved(true);
  }, [key, restored, index, answers]);

  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 1800);
    return () => clearTimeout(t);
  }, [saved]);

  // A successful send clears the saved answers (never in preview, which sends nothing).
  useEffect(() => {
    if (!key || preview || submit.status !== "sent") return;
    clearDraft(storeOf(), key);
  }, [key, preview, submit.status]);

  const changeAnswers = (fn: (a: Record<string, unknown>) => Record<string, unknown>) => {
    dirty.current = true;
    setAnswers(fn);
  };
  const changeIndex = (i: number) => {
    dirty.current = true;
    setIndex(i);
  };

  if (!isOwn && !preview) return null;
  if (preview) {
    return (
      <section id="feedback" className="fb" aria-label="Feedback">
        <StepFlow status={given ?? previewStatus()} answers={answers} setAnswers={changeAnswers} index={index} setIndex={changeIndex} dir={dir} setDir={setDir} editing={editing} setEditing={setEditing} saved={saved} submit={submit} onSubmit={() => {}} preview />
      </section>
    );
  }
  const status = given;
  if (!status) return <section id="feedback" className="fb" aria-label="Feedback"><p className="fb__note">Loading…</p></section>;

  if (status.mine || submit.status === "sent") return <Done status={status} />;
  if (status.submitted) {
    return (
      <section id="feedback" className="fb" aria-label="Feedback">
        <Hero mood="cheer" title="Thanks for the feedback" subtitle="Thank you for your feedback." />
      </section>
    );
  }
  if (!status.open) {
    const before = Date.now() < Date.parse(status.startsAt);
    if (before) return <Teaser status={status} />;
    return (
      <section id="feedback" className="fb" aria-label="Feedback">
        <Hero mood="soft" title="Help shape BlockSlide" subtitle="The feedback round has closed." />
      </section>
    );
  }
  if (!verified) {
    return (
      <section id="feedback" className="fb" aria-label="Feedback">
        <Hero mood="focus" title="Help shape BlockSlide" subtitle="Feedback is for verified GoodDollar players. Verify your identity to join." />
      </section>
    );
  }
  return (
    <section id="feedback" className="fb" aria-label="Feedback">
      <StepFlow status={status} answers={answers} setAnswers={changeAnswers} index={index} setIndex={changeIndex} dir={dir} setDir={setDir} editing={editing} setEditing={setEditing} saved={saved} submit={submit} onSubmit={onSubmit} preview={false} />
    </section>
  );
}

/** Stateful card for the profile: loads the campaign and sends the signed feedback. */
export default function FeedbackCard({ address, isOwn, verified, preview = false }: { address: string | undefined; isOwn: boolean; verified: boolean; preview?: boolean }) {
  const { status, loading, submit, state } = useFeedback(isOwn ? address : undefined);
  if (!isOwn && !preview) return null;
  if (!preview && loading && !status) return <section id="feedback" className="fb" aria-label="Feedback"><p className="fb__note">Loading…</p></section>;
  const campaignId = FEEDBACK_CAMPAIGN.id;
  const key = preview ? previewDraftKey(campaignId) : isOwn && address ? draftKey(address, campaignId) : null;
  return (
    <FeedbackCardView
      status={status}
      submit={state}
      isOwn={isOwn}
      verified={verified}
      onSubmit={(a) => void submit(a)}
      preview={preview}
      draftKey={key}
    />
  );
}
