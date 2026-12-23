import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FeedbackCardView } from "./FeedbackCard";
import type { FeedbackStatus, SubmitState } from "../hooks/useFeedback";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";

const questions = FEEDBACK_CAMPAIGN.questions;
const base: FeedbackStatus = {
  open: true, startsAt: FEEDBACK_CAMPAIGN.startsAt, endsAt: FEEDBACK_CAMPAIGN.endsAt, poolG: 5000, questions,
  count: 3, rewardsLeft: 37, nextRewardG: 200, submitted: false, mine: null,
};
const idle: SubmitState = { status: "idle" };

/** Answers that pass every question, for the review step. */
const complete: Record<string, unknown> = {
  q1: "MiniPay", q2: "Every day", q3: ["The leaderboard"], q4: ["Gas or wallet problems"], q5: 4,
  q6: "Daily rewards", q7: "More daily challenges and cheaper boosts, please.", q8: 9,
};

type Over = Partial<Parameters<typeof FeedbackCardView>[0]>;
const render = (over: Over = {}) =>
  renderToStaticMarkup(createElement(FeedbackCardView, { status: base, submit: idle, isOwn: true, verified: true, onSubmit: () => {}, ...over }));

/** Whether the Send button is disabled in the markup. */
const sendDisabled = (html: string) => /class="btn btn--primary fb-send" disabled=""/.test(html);

describe("FeedbackCardView states", () => {
  it("shows nothing to anyone but the owner", () => {
    expect(render({ isOwn: false })).toBe("");
  });

  it("opens on question 1 of 9, with the hero and both reward pills", () => {
    const html = render();
    expect(html).toContain("Help shape BlockSlide");
    expect(html).toContain("9 quick questions, about 3 minutes");
    expect(html).toContain("Question 1 of 9");
    expect(html).toContain("How did you first hear about BlockSlide?");
    expect(html).toContain("Earn 100 G$");
    expect(html).toContain("First 10 get 200 G$");
    expect(html).toContain("7 of 10 bonus places left");
    expect(html).toContain('type="radio"');
  });

  it("Next waits for a valid answer: disabled on a required question left blank", () => {
    expect(render()).toMatch(/class="btn btn--primary" disabled=""/);
  });

  it("a skippable question can move on while blank", () => {
    const html = render({ initialStep: 8, initialAnswers: complete });
    expect(html).toContain("Question 9 of 9");
    expect(html).toContain("Optional");
    expect(html).toContain(">Review</button>");
    expect(html).not.toMatch(/class="btn btn--primary" disabled=""/);
  });

  it("the bonus pill goes once the first ten places are taken", () => {
    const html = render({ status: { ...base, count: 10 } });
    expect(html).toContain("Earn 100 G$");
    expect(html).not.toContain("First 10 get 200 G$");
  });

  it("the bonus pill shows without a count when the count is unknown", () => {
    const html = render({ status: { ...base, count: null } });
    expect(html).toContain("First 10 get 200 G$");
    expect(html).not.toContain("bonus places left");
  });

  it("a multi-choice question shows how many are picked", () => {
    const html = render({ initialStep: 2, initialAnswers: { q3: ["The leaderboard", "Keeping my streak"] } });
    expect(html).toContain("2 of 3 picked");
    expect(html).toContain('type="checkbox"');
  });

  it("the review step lists every answer, with Send enabled when all are valid", () => {
    const html = render({ initialStep: 9, initialAnswers: complete });
    expect(html).toContain("Check your answers");
    for (const q of questions) expect(html).toContain(q.label);
    expect(html).toContain("Earn 200 G$");
    expect(sendDisabled(html)).toBe(false);
  });

  it("the review step keeps Send disabled while a required answer is missing", () => {
    const { q1: _drop, ...rest } = complete;
    void _drop;
    expect(sendDisabled(render({ initialStep: 9, initialAnswers: rest }))).toBe(true);
  });

  it("the review step says so once the reward pool is finished", () => {
    const html = render({ status: { ...base, rewardsLeft: 0, nextRewardG: null }, initialStep: 9, initialAnswers: complete });
    expect(html).toContain("The reward pool is finished. Feedback is still welcome.");
    expect(html).not.toContain("Earn 200 G$");
  });

  it("before the start, an inviting teaser instead of a form", () => {
    const html = render({ status: { ...base, open: false, startsAt: "2999-01-01T00:00:00Z", endsAt: "2999-02-01T00:00:00Z" } });
    expect(html).toContain("Opens ");
    expect(html).toContain("Earn 100 G$");
    expect(html).not.toContain("Send feedback");
  });

  it("after the end, the round is closed", () => {
    const past = { ...base, open: false, startsAt: "2020-01-01T00:00:00Z", endsAt: "2020-02-01T00:00:00Z" };
    expect(render({ status: past })).toContain("The feedback round has closed.");
  });

  it("unverified players are told why, with no form", () => {
    const html = render({ verified: false });
    expect(html).toContain("verified GoodDollar players");
    expect(html).not.toContain("Next");
  });

  it("already sent (from the server): thanks, no form", () => {
    const html = render({ status: { ...base, submitted: true } });
    expect(html).toContain("Thank you for your feedback.");
    expect(html).not.toContain("Back");
  });

  it("sent in this session: the celebration with a share button", () => {
    const html = render({ status: { ...base, submitted: true }, submit: { status: "sent", rewardG: 200, poolFinished: false } });
    expect(html).toContain("Thank you!");
    expect(html).toContain("We review every answer. Your reward is queued once approved.");
    expect(html).toContain("Share on X");
  });

  it("pending: thanks, reviewed before any reward", () => {
    const html = render({ status: { ...base, submitted: true, mine: { status: "pending", place: null, rewardG: 0, reason: null } } });
    expect(html).toContain("We review it before any reward is queued.");
    expect(html).not.toContain("Back");
  });

  it("approved: the place and the queued reward", () => {
    const html = render({ status: { ...base, submitted: true, mine: { status: "approved", place: 4, rewardG: 100, reason: null } } });
    expect(html).toContain("Approved as place 4: 100 G$ is queued");
  });

  it("paid: the amount sent", () => {
    const html = render({ status: { ...base, submitted: true, mine: { status: "paid", place: 1, rewardG: 200, reason: null } } });
    expect(html).toContain("Paid: 200 G$ was sent to your wallet.");
  });

  it("rejected: the reason, and no reward", () => {
    const html = render({ status: { ...base, submitted: true, mine: { status: "rejected", place: null, rewardG: 0, reason: "Answers were not about the game." } } });
    expect(html).toContain("It wasn&#x27;t approved: Answers were not about the game.");
    expect(html).not.toContain("queued");
  });

  it("a send error shows on the review step, with the answers kept", () => {
    const html = render({
      submit: { status: "error", message: "Keep it under 500 characters." },
      initialStep: 9, initialAnswers: complete,
    });
    expect(html).toContain("Keep it under 500 characters.");
    expect(html).toContain("More daily challenges and cheaper boosts, please.");
  });
});

describe("the preview", () => {
  it("walks the stepper from question 1 and shows the opening note", () => {
    const html = render({ preview: true, isOwn: false, status: null });
    expect(html).toContain("Preview: opens Wed 2:00 PM WAT");
    expect(html).toContain("Question 1 of 9");
    expect(html).toContain("Nothing you enter here is sent.");
  });

  it("the review step shows every answer, with Send disabled", () => {
    const html = render({ preview: true, isOwn: false, status: null, initialStep: 9, initialAnswers: complete });
    for (const q of questions) expect(html).toContain(q.label);
    expect(sendDisabled(html)).toBe(true);
    expect(html).toContain("Preview only: sending is turned off here.");
  });
});
