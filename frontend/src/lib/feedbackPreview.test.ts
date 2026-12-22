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

describe("who sees the preview", () => {
  it("an admin with ?previewFeedback=1 does", () => {
    expect(feedbackPreviewRequested("?previewFeedback=1", ADMIN)).toBe(true);
  });
  it("anyone else, or the flag missing or different, does not", () => {
    expect(feedbackPreviewRequested("?previewFeedback=1", PLAYER)).toBe(false);
    expect(feedbackPreviewRequested("?previewFeedback=1", undefined)).toBe(false);
    expect(feedbackPreviewRequested("", ADMIN)).toBe(false);
    expect(feedbackPreviewRequested("?previewFeedback=0", ADMIN)).toBe(false);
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

  it("shows all nine questions and the opening note, with submit disabled", () => {
    const out = html(true);
    expect(out).toContain("Preview: opens Wed 2:00 PM WAT");
    for (const q of previewStatus().questions) expect(out).toContain(q.label);
    expect(out).toMatch(/fb__send" disabled=""/);
  });

  it("the preview is not shown to anyone but the owner", () => {
    expect(html(true, false)).toBe("");
  });

  it("without the preview flag, a closed round shows the date and no form", () => {
    const out = html(false);
    expect(out).not.toContain("Send feedback");
  });
});
