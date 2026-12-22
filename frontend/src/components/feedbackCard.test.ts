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
const render = (over: Partial<Parameters<typeof FeedbackCardView>[0]> = {}) =>
  renderToStaticMarkup(createElement(FeedbackCardView, { status: base, submit: idle, isOwn: true, verified: true, onSubmit: () => {}, ...over }));

describe("FeedbackCardView states", () => {
  it("shows nothing to anyone but the owner", () => {
    expect(render({ isOwn: false })).toBe("");
  });
  it("open and verified: a field for each question kind, with send disabled until complete", () => {
    const html = render();
    expect(html).toContain("How did you first hear about BlockSlide?");
    expect(html).toContain("Pick up to 3.");
    expect(html).toContain("Very easy");
    expect(html).toContain("Next reward: 200 G$");
    expect(html).toContain('id="feedback"');
    expect(html).toContain("Send feedback");
    expect(html).toContain('type="radio"');
    expect(html).toContain('type="checkbox"');
    expect(html).toMatch(/fb__send" disabled=""/);
  });
  it("before the start and after the end, a date instead of a form", () => {
    const past = { ...base, open: false, startsAt: "2020-01-01T00:00:00Z", endsAt: "2020-02-01T00:00:00Z" };
    expect(render({ status: past })).toContain("The feedback round has closed.");
    expect(render({ status: { ...base, open: false, startsAt: "2999-01-01T00:00:00Z", endsAt: "2999-02-01T00:00:00Z" } })).toContain("Opens ");
  });
  it("unverified players are told why, with no form", () => {
    const html = render({ verified: false });
    expect(html).toContain("verified GoodDollar players");
    expect(html).not.toContain("Send feedback");
  });
  it("pool used: the form stays open and says so", () => {
    const html = render({ status: { ...base, rewardsLeft: 0, nextRewardG: null } });
    expect(html).toContain("Rewards pool finished. Feedback is still welcome.");
    expect(html).toContain("Send feedback");
  });
  it("already sent (from the server): thanks, no form", () => {
    const html = render({ status: { ...base, submitted: true } });
    expect(html).toContain("Thank you for your feedback.");
    expect(html).not.toContain("Send feedback");
  });
  it("sent in this session: says it is under review, not paid", () => {
    const html = render({ status: { ...base, submitted: true }, submit: { status: "sent", rewardG: 200, poolFinished: false } });
    expect(html).toContain("We review it before any reward is queued.");
  });
  it("pending: thanks, reviewed before any reward", () => {
    const html = render({ status: { ...base, submitted: true, mine: { status: "pending", place: null, rewardG: 0, reason: null } } });
    expect(html).toContain("We review it before any reward is queued.");
    expect(html).not.toContain("Send feedback");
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
  it("an error is shown with the form", () => {
    expect(render({ submit: { status: "error", message: "Keep it under 500 characters." } })).toContain("Keep it under 500 characters.");
  });
});
