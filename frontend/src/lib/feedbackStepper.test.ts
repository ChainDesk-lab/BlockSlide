import { describe, expect, it } from "vitest";
import { FEEDBACK_CAMPAIGN, type FeedbackQuestion } from "../config/campaigns";
import {
  answerSummary, bonusPlacesLeft, canAdvance, clearDraft, draftKey, previewDraftKey, DRAFT_PREFIX, loadDraft, pipLineFor, progressPct,
  reviewIndex, saveDraft, scoreHue, stepLabel, textCounter, type DraftStore,
} from "./feedbackStepper";

const Q = Object.fromEntries(FEEDBACK_CAMPAIGN.questions.map((q) => [q.id, q])) as Record<string, FeedbackQuestion>;
const TOTAL = FEEDBACK_CAMPAIGN.questions.length;

/** An in-memory store, optionally one that throws on every call (blocked storage). */
function memoryStore(opts: { throws?: boolean } = {}): DraftStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  const boom = () => { throw new Error("blocked"); };
  return {
    data,
    getItem: (k) => (opts.throws ? boom() : data.get(k) ?? null),
    setItem: (k, v) => (opts.throws ? boom() : void data.set(k, v)),
    removeItem: (k) => (opts.throws ? boom() : void data.delete(k)),
  };
}

describe("canAdvance: when Next is allowed", () => {
  it("a required single choice needs a pick", () => {
    expect(canAdvance(Q.q1, undefined)).toBe(false);
    expect(canAdvance(Q.q1, "MiniPay")).toBe(true);
    expect(canAdvance(Q.q1, "Not an option")).toBe(false);
  });
  it("a multi choice needs at least one pick and no more than the max", () => {
    expect(canAdvance(Q.q3, [])).toBe(false);
    expect(canAdvance(Q.q3, ["The leaderboard"])).toBe(true);
    expect(canAdvance(Q.q3, ["The leaderboard", "Keeping my streak", "Playing alongside friends", "Pip and the celebrations"])).toBe(false);
  });
  it("the exclusive option cannot be combined with others", () => {
    expect(canAdvance(Q.q4, ["Nothing, I'm happy"])).toBe(true);
    expect(canAdvance(Q.q4, ["Nothing, I'm happy", "Gas or wallet problems"])).toBe(false);
  });
  it("a scale needs a whole number in range", () => {
    expect(canAdvance(Q.q5, 1)).toBe(true);
    expect(canAdvance(Q.q5, 6)).toBe(false);
    expect(canAdvance(Q.q5, undefined)).toBe(false);
    expect(canAdvance(Q.q8, 0)).toBe(true);
    expect(canAdvance(Q.q8, 10)).toBe(true);
    expect(canAdvance(Q.q8, 11)).toBe(false);
  });
  it("a required text answer needs 20 characters after trimming", () => {
    expect(canAdvance(Q.q7, "a".repeat(19))).toBe(false);
    expect(canAdvance(Q.q7, "   " + "a".repeat(19) + "   ")).toBe(false);
    expect(canAdvance(Q.q7, "a".repeat(20))).toBe(true);
    expect(canAdvance(Q.q7, "a".repeat(501))).toBe(false);
  });
  it("Q9 is optional: blank is fine, but a short answer is not", () => {
    expect(canAdvance(Q.q9, undefined)).toBe(true);
    expect(canAdvance(Q.q9, "")).toBe(true);
    expect(canAdvance(Q.q9, "too short")).toBe(false);
    expect(canAdvance(Q.q9, "a".repeat(20))).toBe(true);
  });
});

describe("steps and progress", () => {
  it("labels questions 1 to 9, then the review", () => {
    expect(stepLabel(0, TOTAL)).toBe("Question 1 of 9");
    expect(stepLabel(2, TOTAL)).toBe("Question 3 of 9");
    expect(stepLabel(reviewIndex(TOTAL), TOTAL)).toBe("Review");
  });
  it("the bar grows with every step and is full on the review", () => {
    const pcts = Array.from({ length: TOTAL + 1 }, (_, i) => progressPct(i, TOTAL));
    for (let i = 1; i < pcts.length; i++) expect(pcts[i]).toBeGreaterThan(pcts[i - 1]);
    expect(pcts[0]).toBeCloseTo(10);
    expect(pcts[TOTAL]).toBe(100);
  });
  it("the bar stays within 0 to 100", () => {
    expect(progressPct(-5, TOTAL)).toBe(0);
    expect(progressPct(99, TOTAL)).toBe(100);
  });
});

describe("bonus places and Pip's lines", () => {
  it("counts down the first ten places", () => {
    expect(bonusPlacesLeft(0, 10)).toBe(10);
    expect(bonusPlacesLeft(3, 10)).toBe(7);
    expect(bonusPlacesLeft(10, 10)).toBe(0);
    expect(bonusPlacesLeft(42, 10)).toBe(0);
    expect(bonusPlacesLeft(null, 10)).toBeNull();
  });
  it("Pip speaks on a few steps and stays quiet between", () => {
    expect(pipLineFor(4, TOTAL)).toBe("Nice, halfway there!");
    expect(pipLineFor(6, TOTAL)).toContain("Almost there");
    expect(pipLineFor(8, TOTAL)).toBe("Last one! Skip it if you like.");
    expect(pipLineFor(reviewIndex(TOTAL), TOTAL)).toBe("Look it over, then send.");
    expect(pipLineFor(1, TOTAL)).toBeNull();
  });
});

describe("text counter", () => {
  it("counts trimmed characters and turns reached at the minimum", () => {
    expect(textCounter("  hi ", { minLength: 20, required: true })).toMatchObject({ n: 2, reached: false, optionalEmpty: false });
    expect(textCounter("a".repeat(20), { minLength: 20, required: true })).toMatchObject({ n: 20, reached: true });
  });
  it("an empty optional answer shows as optional, not as a shortfall", () => {
    expect(textCounter("", { minLength: 20, required: false })).toMatchObject({ optionalEmpty: true });
    expect(textCounter("", { minLength: 20, required: true })).toMatchObject({ optionalEmpty: false, reached: false });
  });
});

describe("score colour and review text", () => {
  it("runs from red (0) through amber to green (120) across the scale", () => {
    expect(scoreHue(0, 0, 10)).toBe(0);
    expect(scoreHue(10, 0, 10)).toBe(120);
    expect(scoreHue(5, 0, 10)).toBe(60);
  });
  it("summarises each kind of answer for the review step", () => {
    expect(answerSummary(Q.q3, ["The leaderboard", "Keeping my streak"])).toBe("The leaderboard, Keeping my streak");
    expect(answerSummary(Q.q5, 4)).toBe("4");
    expect(answerSummary(Q.q1, "MiniPay")).toBe("MiniPay");
    expect(answerSummary(Q.q9, undefined)).toBe("");
  });
});

describe("saved progress", () => {
  const key = draftKey("0xABCDef0000000000000000000000000000000001", "feedback-2026-12");

  it("keys the draft by wallet, lower-cased", () => {
    expect(key).toBe(DRAFT_PREFIX + "0xabcdef0000000000000000000000000000000001:feedback-2026-12");
    expect(previewDraftKey("feedback-2026-12")).toBe(DRAFT_PREFIX + "preview:feedback-2026-12");
    expect(draftKey("0xAAA", "c1")).not.toBe(draftKey("0xBBB", "c1"));
  });

  it("round-trips the step and the answers", () => {
    const store = memoryStore();
    saveDraft(store, key, { index: 3, answers: { q1: "MiniPay", q5: 4 } });
    expect(loadDraft(store, key, FEEDBACK_CAMPAIGN.questions)).toEqual({ index: 3, answers: { q1: "MiniPay", q5: 4 } });
  });

  it("clearing removes it", () => {
    const store = memoryStore();
    saveDraft(store, key, { index: 1, answers: {} });
    clearDraft(store, key);
    expect(loadDraft(store, key, FEEDBACK_CAMPAIGN.questions)).toBeNull();
  });

  it("drops answers to questions that no longer exist", () => {
    const store = memoryStore();
    store.setItem(key, JSON.stringify({ index: 2, answers: { q1: "MiniPay", gone: "x" } }));
    expect(loadDraft(store, key, FEEDBACK_CAMPAIGN.questions)).toEqual({ index: 2, answers: { q1: "MiniPay" } });
  });

  it("rejects a bad index, a bad shape, and unreadable JSON", () => {
    const store = memoryStore();
    store.setItem(key, JSON.stringify({ index: 99, answers: {} }));
    expect(loadDraft(store, key, FEEDBACK_CAMPAIGN.questions)).toBeNull();
    store.setItem(key, JSON.stringify({ index: 1, answers: [] }));
    expect(loadDraft(store, key, FEEDBACK_CAMPAIGN.questions)).toBeNull();
    store.setItem(key, "{not json");
    expect(loadDraft(store, key, FEEDBACK_CAMPAIGN.questions)).toBeNull();
  });

  it("with no store (blocked), load gives nothing and save and clear do nothing", () => {
    expect(loadDraft(null, key, FEEDBACK_CAMPAIGN.questions)).toBeNull();
    expect(() => saveDraft(null, key, { index: 0, answers: {} })).not.toThrow();
    expect(() => clearDraft(null, key)).not.toThrow();
  });

  it("a store that throws on every call never breaks the form", () => {
    const store = memoryStore({ throws: true });
    expect(() => saveDraft(store, key, { index: 0, answers: {} })).not.toThrow();
    expect(() => clearDraft(store, key)).not.toThrow();
    expect(loadDraft(store, key, FEEDBACK_CAMPAIGN.questions)).toBeNull();
  });
});
