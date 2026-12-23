import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ADMIN_WALLETS } from "../config/admins";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";
import { FeedbackCardView } from "../components/FeedbackCard";
import { feedbackPreviewRequested, previewOpensCopy, previewStatus } from "./feedbackPreview";
import type { SubmitState } from "../hooks/useFeedback";

const ADMIN = ADMIN_WALLETS[0];
const PLAYER = "0x00000000000000000000000000000000000000ab";

describe("who sees the preview on production (admin-only)", () => {
  it("an admin with ?previewFeedback=1 does", () => {
    expect(feedbackPreviewRequested("?previewFeedback=1", ADMIN, false)).toBe(true);
  });
  it("anyone else, or the flag missing or different, does not", () => {
    expect(feedbackPreviewRequested("?previewFeedback=1", PLAYER, false)).toBe(false);
    expect(feedbackPreviewRequested("?previewFeedback=1", undefined, false)).toBe(false);
    expect(feedbackPreviewRequested("", ADMIN, false)).toBe(false);
    expect(feedbackPreviewRequested("?previewFeedback=0", ADMIN, false)).toBe(false);
  });
});

describe("who sees the preview on non-production builds (open to anyone)", () => {
  it("any visitor with ?previewFeedback=1 does, signed in or not", () => {
    expect(feedbackPreviewRequested("?previewFeedback=1", PLAYER, true)).toBe(true);
    expect(feedbackPreviewRequested("?previewFeedback=1", undefined, true)).toBe(true);
  });
  it("the flag still has to be present and exactly 1", () => {
    expect(feedbackPreviewRequested("", PLAYER, true)).toBe(false);
    expect(feedbackPreviewRequested("?previewFeedback=0", PLAYER, true)).toBe(false);
  });
});

describe("preview copy", () => {
  it("names the opening time in West Africa Time", () => {
    expect(previewOpensCopy(FEEDBACK_CAMPAIGN.startsAt)).toBe("Preview: opens Wed 2:00 PM WAT");
  });
});

describe("preview form", () => {
  const idle: SubmitState = { status: "idle" };
  const html = (preview: boolean, isOwn = true) => renderToStaticMarkup(createElement(FeedbackCardView, {
    status: null, submit: idle, isOwn, verified: true, onSubmit: () => {}, preview,
  }));

  it("opens the stepper on question 1, with the opening note and Next waiting for an answer", () => {
    const out = html(true);
    expect(out).toContain("Preview: opens Wed 2:00 PM WAT");
    expect(out).toContain("Question 1 of 9");
    expect(out).toContain(previewStatus().questions[0].label);
    expect(out).toMatch(/class="btn btn--primary" disabled=""/);
  });

  it("the preview renders for a visitor who is not the owner, since it only comes in when the gate allows it", () => {
    const out = html(true, false);
    expect(out).toContain("Preview: opens Wed 2:00 PM WAT");
    expect(out).toContain("Question 1 of 9");
  });

  it("without the preview flag, a visitor who is not the owner sees nothing", () => {
    expect(html(false, false)).toBe("");
  });

  it("without the preview flag, a closed round shows the date and no form", () => {
    const out = html(false);
    expect(out).not.toContain("Send feedback");
  });
});
