/**
 * The feedback stepper's logic, pure and unit-tested: step labels and progress, when Next is allowed, the
 * bonus-place count, Pip's lines, the text counter, score colours, and the saved draft (in localStorage, with
 * every storage call guarded so a blocked or full store never breaks the form).
 */
import type { FeedbackQuestion } from "../config/campaigns";
import { answerError } from "./feedbackBounty";

/** Index of the review step: one past the last question. */
export const reviewIndex = (total: number): number => total;

/** Whether the answer to `q` is good enough to move on. Optional questions can be left blank. */
export function canAdvance(q: FeedbackQuestion, value: unknown): boolean {
  return answerError(q, value) === null;
}

/** "Question 3 of 9", or "Review" on the last step. */
export function stepLabel(index: number, total: number): string {
  return index >= reviewIndex(total) ? "Review" : `Question ${index + 1} of ${total}`;
}

/** Share of the bar to fill: question 1 is a tenth, the review step is full. Moves smoothly between steps. */
export function progressPct(index: number, total: number): number {
  const steps = total + 1;
  return Math.min(100, Math.max(0, ((index + 1) / steps) * 100));
}

/** Bonus places still open, or null when the count is not known. */
export function bonusPlacesLeft(count: number | null, firstCount: number): number | null {
  if (count === null || !Number.isFinite(count)) return null;
  return Math.max(0, firstCount - count);
}

/** Pip's short line on a few steps. Fixed by step, so it is the same on every render. */
const PIP_LINES: Record<number, string> = {
  4: "Nice, halfway there!",
  6: "Almost there, you're doing great.",
  8: "Last one! Skip it if you like.",
};
export function pipLineFor(index: number, total: number): string | null {
  if (index === reviewIndex(total)) return "Look it over, then send.";
  return PIP_LINES[index] ?? null;
}

/** Live counter for a text answer: characters typed (trimmed) and whether the minimum is reached. */
export function textCounter(text: string, q: { minLength: number; required: boolean }): { n: number; reached: boolean; optionalEmpty: boolean } {
  const n = text.trim().length;
  return { n, reached: n >= q.minLength, optionalEmpty: !q.required && n === 0 };
}

/** Colour for a scale step: hue 0 (red) at the low end to 120 (green) at the high end. */
export function scoreHue(value: number, min: number, max: number): number {
  if (max <= min) return 120;
  return Math.round(120 * ((value - min) / (max - min)));
}

/** One line for the review step: the chosen options, the scale value, or the text. Blank when skipped. */
export function answerSummary(q: FeedbackQuestion, value: unknown): string {
  if (q.kind === "multi") return Array.isArray(value) ? value.join(", ") : "";
  if (q.kind === "scale") return value === undefined || value === null || value === "" ? "" : String(value);
  return typeof value === "string" ? value.trim() : "";
}

// ---- Saved progress -------------------------------------------------------

export const DRAFT_PREFIX = "blockslide:feedback-draft:v1:";
export interface FeedbackDraft { index: number; answers: Record<string, unknown> }
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Saved progress for one wallet in one round. */
export function draftKey(address: string, campaignId: string): string {
  return `${DRAFT_PREFIX}${address.toLowerCase()}:${campaignId}`;
}

/** Saved progress for the preview (no wallet). Separate from any real player's key. */
export function previewDraftKey(campaignId: string): string {
  return `${DRAFT_PREFIX}preview:${campaignId}`;
}

/** The browser's localStorage, or null when it is blocked (private mode, disabled storage). */
export function defaultDraftStore(): DraftStore | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * The saved draft, checked against the current questions: a wrong index, a bad shape or unreadable JSON gives
 * null, and answers to questions that no longer exist are dropped.
 */
export function loadDraft(store: DraftStore | null, key: string, questions: readonly FeedbackQuestion[]): FeedbackDraft | null {
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const { index, answers } = parsed as { index?: unknown; answers?: unknown };
    if (!Number.isInteger(index) || (index as number) < 0 || (index as number) > reviewIndex(questions.length)) return null;
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) return null;
    const known = new Set(questions.map((q) => q.id));
    const kept: Record<string, unknown> = {};
    for (const [id, v] of Object.entries(answers as Record<string, unknown>)) if (known.has(id)) kept[id] = v;
    return { index: index as number, answers: kept };
  } catch {
    return null;
  }
}

export function saveDraft(store: DraftStore | null, key: string, draft: FeedbackDraft): void {
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify(draft));
  } catch {
    /* storage full or blocked: the answers stay on screen, they just aren't kept across a reload */
  }
}

export function clearDraft(store: DraftStore | null, key: string): void {
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    /* nothing to clear */
  }
}
