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
  it("requires the required questions and trims the rest", () => {
    const r = checkAnswers(C, { q1: "  Love the blocks and the calm pace  ", q2: "Faster loading on phones", q3: "" });
    expect(r).toEqual({ ok: true, answers: { q1: "Love the blocks and the calm pace", q2: "Faster loading on phones" } });
  });

  it("names the first missing required answer", () => {
    const r = checkAnswers(C, { q1: "Love the blocks and the calm pace" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("What is the first thing");
  });

  it("rejects over-long answers and drops unknown keys", () => {
    expect(checkAnswers(C, { q1: "a".repeat(501), q2: "b".repeat(30) }).ok).toBe(false);
    const r = checkAnswers(C, { q1: "a".repeat(25), q2: "b".repeat(25), admin: "yes" });
    expect(r).toEqual({ ok: true, answers: { q1: "a".repeat(25), q2: "b".repeat(25) } });
  });

  it("needs at least 20 characters for every answer given", () => {
    const short = checkAnswers(C, { q1: "Too short", q2: "This one is long enough to count" });
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.error).toContain("at least 20 characters");
    expect(checkAnswers(C, { q1: "This one is long enough to count", q2: "This one is long enough to count", q3: "meh" }).ok).toBe(false);
    expect(checkAnswers(C, { q1: "This one is long enough to count", q2: "This one is long enough to count", q3: "" }).ok).toBe(true);
  });

  it("rejects a non-object body", () => {
    expect(checkAnswers(C, null).ok).toBe(false);
    expect(checkAnswers(C, ["q1"]).ok).toBe(false);
  });
});
