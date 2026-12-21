import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { XCampaignCardView } from "./XCampaignCard";
import type { XStatus, XSubmitState } from "../hooks/useXCampaign";
import { X_CAMPAIGN } from "../config/campaigns";

const base: XStatus = { open: true, startsAt: X_CAMPAIGN.startsAt, endsAt: X_CAMPAIGN.endsAt, rewardG: 100, slotsLeft: 50, mine: null };
const idle: XSubmitState = { status: "idle" };
const render = (over: Partial<Parameters<typeof XCampaignCardView>[0]> = {}) =>
  renderToStaticMarkup(createElement(XCampaignCardView, { status: base, submit: idle, isOwn: true, verified: true, onSubmit: () => {}, ...over }));

describe("XCampaignCardView states", () => {
  it("shows nothing to anyone but the owner", () => {
    expect(render({ isOwn: false })).toBe("");
  });
  it("open and verified: the form, the reward and the slots left", () => {
    const html = render();
    expect(html).toContain("100 G$ for an approved post");
    expect(html).toContain("50 left");
    expect(html).toContain("Send entry");
    expect(html).toContain('type="file"');
  });
  it("before the start and after the end", () => {
    expect(render({ status: { ...base, open: false, startsAt: "2999-01-01T00:00:00Z", endsAt: "2999-02-01T00:00:00Z" } })).toContain("Opens ");
    expect(render({ status: { ...base, open: false, startsAt: "2020-01-01T00:00:00Z", endsAt: "2020-02-01T00:00:00Z" } })).toContain("The X campaign has closed.");
  });
  it("pool used up: closed with no form", () => {
    const html = render({ status: { ...base, slotsLeft: 0 } });
    expect(html).toContain("pool is used up");
    expect(html).not.toContain("Send entry");
  });
  it("unverified: explained, no form", () => {
    const html = render({ verified: false });
    expect(html).toContain("verified GoodDollar players");
    expect(html).not.toContain("Send entry");
  });
  it("pending, approved, paid show the status and the post link, with no form", () => {
    for (const [status, text] of [["pending", "Received."], ["approved", "Approved: 100 G$ is queued"], ["paid", "Paid: 100 G$ was sent"]] as const) {
      const html = render({ status: { ...base, mine: { status, postUrl: "https://x.com/a/status/1", reason: null } } });
      expect(html).toContain(text);
      expect(html).toContain('href="https://x.com/a/status/1"');
      expect(html).not.toContain("Send entry");
    }
  });
  it("rejected: the reason is shown and the form is offered again", () => {
    const html = render({ status: { ...base, mine: { status: "rejected", postUrl: "https://x.com/a/status/1", reason: "The screenshot doesn't show the post." } } });
    expect(html).toContain("Not approved: The screenshot doesn&#x27;t show the post.");
    expect(html).toContain("Send entry");
  });
  it("an error from the server is shown", () => {
    expect(render({ submit: { status: "error", message: "That post has already been sent by another player." } })).toContain("already been sent by another player");
  });
});
