import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FeedbackCardView } from "./FeedbackCard";
import type { FeedbackStatus, SubmitState } from "../hooks/useFeedback";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";

const questions = FEEDBACK_CAMPAIGN.questions.map(({ id, label, maxLength, required }) => ({ id, label, maxLength, required }));
const base: FeedbackStatus = {
  open: true, startsAt: FEEDBACK_CAMPAIGN.startsAt, endsAt: FEEDBACK_CAMPAIGN.endsAt, poolG: 5000, questions,
  count: 3, rewardsLeft: 37, nextRewardG: 200, submitted: false,
};
const idle: SubmitState = { status: "idle" };
const render = (over: Partial<Parameters<typeof FeedbackCardView>[0]> = {}) =>
  renderToStaticMarkup(createElement(FeedbackCardView, { status: base, submit: idle, isOwn: true, verified: true, onSubmit: () => {}, ...over }));

describe("FeedbackCardView states", () => {
  it("shows nothing to anyone but the owner", () => {
    expect(render({ isOwn: false })).toBe("");
  });
  it("open and verified: the questions and the next reward", () => {
    const html = render();
    expect(html).toContain("What do you enjoy most about BlockSlide?");
    expect(html).toContain("Next reward: 200 G$");
    expect(html).toContain('id="feedback"');
    expect(html).toContain("Send feedback");
  });
  it("before the start and after the end, a date instead of a form", () => {
    const past = { ...base, open: false, startsAt: "2020-01-01T00:00:00Z", endsAt: "2020-02-01T00:00:00Z" };
    expect(render({ status: past })).toContain("The feedback round has closed.");
    expect(render({ status: { ...base, open: false, startsAt: "2999-01-01T00:00:00Z", endsAt: "2999-02-01T00:00:00Z" } })).toContain("Feedback opens");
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
  it("sent in this session: says the reward is queued", () => {
    const html = render({ status: { ...base, submitted: true }, submit: { status: "sent", rewardG: 200, poolFinished: false } });
    expect(html).toContain("200 G$ is queued");
  });
  it("an error is shown with the form", () => {
    expect(render({ submit: { status: "error", message: "Keep it under 500 characters." } })).toContain("Keep it under 500 characters.");
  });
});
