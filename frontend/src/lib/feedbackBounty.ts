/**
 * Feedback bounty rules (pure; the Redis and chain work is in app/api/feedback). The config is in
 * src/config/campaigns.ts.
 */
import type { FeedbackCampaign, FeedbackQuestion } from "../config/campaigns";

/** The amount the n-th submission (1-based) would get, before the pool is checked. */
const amountAt = (n: number, c: FeedbackCampaign): number => (n <= c.firstCount ? c.firstRewardG : c.rewardG);

/**
 * How many people the pool covers, walking the amounts in order and stopping before the pool would be
 * overspent. With the shipped config: 10 at 200 G$ then 30 at 100 G$, so 40.
 */
export function maxPeople(c: FeedbackCampaign): number {
  let used = 0;
  let n = 0;
  while (n < MAX_COUNT) {
    const next = amountAt(n + 1, c);
    if (next <= 0 || used + next > c.poolG) break;
    used += next;
    n++;
  }
  return n;
}

/** The reward for the n-th submission (1-based): 0 once the pool is used. */
export function rewardFor(n: number, c: FeedbackCampaign): number {
  if (!Number.isInteger(n) || n < 1 || n > maxPeople(c)) return 0;
  return amountAt(n, c);
}

/** Upper bound on the walk; far above any real pool, so a bad config can't loop forever. */
const MAX_COUNT = 10_000;

/** Whether the campaign accepts submissions at `now` (ms). Start inclusive, end exclusive. */
export function feedbackOpen(c: FeedbackCampaign, now: number): boolean {
  return now >= Date.parse(c.startsAt) && now < Date.parse(c.endsAt);
}

/** The shortest text answer that counts, for a text question. */
export const MIN_ANSWER_CHARS = 20;

/** Separator for a multi-choice answer as stored (option labels never contain it). */
export const MULTI_SEP = " | ";

export type AnswerCheck = { ok: true; answers: Record<string, string> } | { ok: false; error: string };

const isBlank = (q: FeedbackQuestion, raw: unknown): boolean => {
  if (q.kind === "multi") return !Array.isArray(raw) || raw.length === 0;
  if (q.kind === "scale") return raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
  return typeof raw !== "string" || raw.trim() === "";
};

/** Why one answer is not acceptable for its question, or null when it is (a blank optional answer is fine). */
export function answerError(q: FeedbackQuestion, raw: unknown): string | null {
  if (isBlank(q, raw)) return q.required ? `Please answer: ${q.label}` : null;
  switch (q.kind) {
    case "single":
      return typeof raw === "string" && q.options.includes(raw) ? null : `Pick one of the options for "${q.label}".`;
    case "multi": {
      if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string" || !q.options.includes(v))) {
        return `Pick from the options for "${q.label}".`;
      }
      if (new Set(raw).size !== raw.length) return `Each option can be picked once for "${q.label}".`;
      if (q.exclusive && raw.includes(q.exclusive) && raw.length > 1) {
        return `"${q.exclusive}" can't be picked with other options for "${q.label}".`;
      }
      return raw.length > q.max ? `Pick up to ${q.max} for "${q.label}".` : null;
    }
    case "scale": {
      const n = typeof raw === "number" ? raw : Number(raw);
      return Number.isInteger(n) && n >= q.min && n <= q.max ? null : `Choose a number from ${q.min} to ${q.max} for "${q.label}".`;
    }
    case "text": {
      const text = typeof raw === "string" ? raw.trim() : "";
      if (text.length < q.minLength) return `Write at least ${q.minLength} characters for "${q.label}".`;
      return text.length > q.maxLength ? `Keep "${q.label}" under ${q.maxLength} characters.` : null;
    }
  }
}

/** The stored form of one accepted answer. */
export function normalizeAnswer(q: FeedbackQuestion, raw: unknown): string {
  if (q.kind === "multi") return (raw as string[]).join(MULTI_SEP);
  if (q.kind === "scale") return String(Number(raw));
  return typeof raw === "string" ? raw.trim() : "";
}

/** Keeps only the configured questions, checks each one for its kind, and stores the answers as strings. */
export function checkAnswers(questions: readonly FeedbackQuestion[], raw: unknown): AnswerCheck {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Answers are missing." };
  const input = raw as Record<string, unknown>;
  const answers: Record<string, string> = {};
  for (const q of questions) {
    const err = answerError(q, input[q.id]);
    if (err) return { ok: false, error: err };
    if (!isBlank(q, input[q.id])) answers[q.id] = normalizeAnswer(q, input[q.id]);
  }
  return { ok: true, answers };
}

/** The message a player signs to submit feedback (same freshness rule as the other signed requests). */
export function feedbackMessage(address: string, issuedAt: string): string {
  return `BlockSlide: send feedback\nWallet: ${address.toLowerCase()}\nIssued: ${issuedAt}`;
}

/** One CSV line: cells quoted when they contain a comma, quote or line break; quotes doubled. */
export function csvLine(cells: Array<string | number | null | undefined>): string {
  return cells.map((c) => {
    const s = c === null || c === undefined ? "" : String(c);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(",");
}
