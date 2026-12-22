import { describe, expect, it } from "vitest";
import type { FeedbackCampaign } from "../config/campaigns";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";
import { checkAnswers, feedbackOpen, maxPeople, rewardFor } from "./feedbackBounty";

const C = FEEDBACK_CAMPAIGN;

describe("rewards", () => {
  it("pays 200 G$ to the first 10, then 100 G$ each, and the pool covers exactly 40 people", () => {
    expect(maxPeople(C)).toBe(40);
    expect(rewardFor(1, C)).toBe(200);
    expect(rewardFor(10, C)).toBe(200);
    expect(rewardFor(11, C)).toBe(100);
    expect(rewardFor(40, C)).toBe(100);
    expect(rewardFor(41, C)).toBe(0);
  });

  it("pays nothing for an impossible count", () => {
    expect(rewardFor(0, C)).toBe(0);
    expect(rewardFor(-3, C)).toBe(0);
    expect(rewardFor(2.5, C)).toBe(0);
  });

  it("the total paid never exceeds the pool", () => {
    let total = 0;
    for (let n = 1; n <= 100; n++) total += rewardFor(n, C);
    expect(total).toBe(C.poolG);
  });

  it("a pool too small for the higher tier never overspends", () => {
    const small: FeedbackCampaign = { ...C, poolG: 1000 };
    expect(maxPeople(small)).toBe(5);
    expect(rewardFor(5, small)).toBe(200);
    expect(rewardFor(6, small)).toBe(0);
    let total = 0;
    for (let n = 1; n <= 50; n++) total += rewardFor(n, small);
    expect(total).toBeLessThanOrEqual(1000);
  });
});

describe("window", () => {
  it("opens at the start instant and closes at the end instant", () => {
    expect(feedbackOpen(C, Date.parse(C.startsAt))).toBe(true);
    expect(feedbackOpen(C, Date.parse(C.startsAt) - 1)).toBe(false);
    expect(feedbackOpen(C, Date.parse(C.endsAt))).toBe(false);
  });
});

describe("answers", () => {
  const Q = C.questions;
  const good = {
    q1: "Friend or referral link", q2: "Every day", q3: ["Beating my high score"], q4: ["Nothing, I'm happy"],
    q5: 5, q6: "Undo / Rewind", q7: "This one is long enough to count", q8: 0,
  };

  it("accepts a complete set and stores each answer as a string", () => {
    const r = checkAnswers(Q, { ...good, q3: ["Beating my high score", "The leaderboard"], q5: "5" });
    expect(r).toEqual({ ok: true, answers: { ...good, q3: "Beating my high score | The leaderboard", q4: "Nothing, I'm happy", q5: "5", q8: "0" } });
  });

  it("the optional question may be left out, and a blank one is dropped", () => {
    expect(checkAnswers(Q, { ...good, q9: "" }).ok).toBe(true);
    expect(checkAnswers(Q, good).ok).toBe(true);
  });

  it("a missing required answer is named", () => {
    const r = checkAnswers(Q, { ...good, q6: undefined });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("Which feature");
  });

  it("single choice must be one of the options", () => {
    expect(checkAnswers(Q, { ...good, q1: "A TV advert" }).ok).toBe(false);
  });

  it("multi choice: at most the max, from the options, each once", () => {
    expect(checkAnswers(Q, { ...good, q3: ["Undo", "The leaderboard", "Keeping my streak", "Pip and the celebrations"] }).ok).toBe(false);
    expect(checkAnswers(Q, { ...good, q4: ["Gas or wallet problems", "Gas or wallet problems"] }).ok).toBe(false);
    expect(checkAnswers(Q, { ...good, q4: ["Made up"] }).ok).toBe(false);
    expect(checkAnswers(Q, { ...good, q3: [] }).ok).toBe(false);
  });

  it("the exclusive option can't be picked with another", () => {
    expect(checkAnswers(Q, { ...good, q4: ["Nothing, I'm happy", "Gas or wallet problems"] }).ok).toBe(false);
    expect(checkAnswers(Q, { ...good, q4: ["Nothing, I'm happy"] }).ok).toBe(true);
    expect(checkAnswers(Q, { ...good, q4: ["Gas or wallet problems", "Rewards feel too small"] }).ok).toBe(true);
  });

  it("scale: an integer inside its range", () => {
    expect(checkAnswers(Q, { ...good, q5: 6 }).ok).toBe(false);
    expect(checkAnswers(Q, { ...good, q5: 0 }).ok).toBe(false);
    expect(checkAnswers(Q, { ...good, q8: 10 }).ok).toBe(true);
    expect(checkAnswers(Q, { ...good, q8: 2.5 }).ok).toBe(false);
  });

  it("the required text answer is at least 20 characters and at most 500", () => {
    expect(checkAnswers(Q, { ...good, q7: "Too short" }).ok).toBe(false);
    expect(checkAnswers(Q, { ...good, q7: "a".repeat(501) }).ok).toBe(false);
    expect(checkAnswers(Q, { ...good, q7: "  padded to twenty chars  " }).ok).toBe(true);
  });

  it("an optional text answer, if given, follows the same length rule", () => {
    expect(checkAnswers(Q, { ...good, q9: "meh" }).ok).toBe(false);
    expect(checkAnswers(Q, { ...good, q9: "Long enough to count as an answer" }).ok).toBe(true);
  });

  it("rejects a non-object body", () => {
    expect(checkAnswers(Q, null).ok).toBe(false);
    expect(checkAnswers(Q, ["q1"]).ok).toBe(false);
  });
});

describe("question set", () => {
  it("nine questions, q1 to q9, only q9 optional", () => {
    expect(C.questions.map((q) => q.id)).toEqual(["q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8", "q9"]);
    expect(C.questions.filter((q) => !q.required).map((q) => q.id)).toEqual(["q9"]);
  });
  it("every choice question has options and a sensible limit", () => {
    for (const q of C.questions) {
      if (q.kind === "single" || q.kind === "multi") {
        expect(q.options.length).toBeGreaterThan(1);
        expect(new Set(q.options).size).toBe(q.options.length);
      }
      if (q.kind === "multi") expect(q.max).toBeGreaterThan(0);
      if (q.kind === "multi") expect(q.max).toBeLessThanOrEqual(q.options.length);
    }
  });
});

