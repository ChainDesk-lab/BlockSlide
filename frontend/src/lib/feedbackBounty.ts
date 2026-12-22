/**
 * Feedback bounty rules (pure; the Redis and chain work is in app/api/feedback). The config is in
 * src/config/campaigns.ts.
 */
import type { FeedbackCampaign } from "../config/campaigns";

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

/** The shortest answer that counts (a required answer, and any optional answer that is given). */
export const MIN_ANSWER_CHARS = 20;

export type AnswerCheck = { ok: true; answers: Record<string, string> } | { ok: false; error: string };

/** Keeps only the configured questions, trimmed. Missing required answers or over-long answers fail. */
export function checkAnswers(c: FeedbackCampaign, raw: unknown): AnswerCheck {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Answers are missing." };
  const input = raw as Record<string, unknown>;
  const answers: Record<string, string> = {};
  for (const q of c.questions) {
    const v = input[q.id];
    const text = typeof v === "string" ? v.trim() : "";
    if (!text) {
      if (q.required) return { ok: false, error: `Please answer: ${q.label}` };
      continue;
    }
    if (text.length < MIN_ANSWER_CHARS) return { ok: false, error: `Write at least ${MIN_ANSWER_CHARS} characters for "${q.label}".` };
    if (text.length > q.maxLength) return { ok: false, error: `Keep "${q.label}" under ${q.maxLength} characters.` };
    answers[q.id] = text;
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
