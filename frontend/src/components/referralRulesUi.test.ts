/**
 * The referral rules as players see them: the rewards panel in the Invite card (rules, request
 * limits) and each invited friend's progress badge. How to Play is covered in howToPlay.test.ts.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReferralRewards from "./ReferralRewards";
import { InviteCard, inviteeProgress, type InviteeView } from "./ProfilePanels";
import type { PayoutSummary } from "../hooks/useReferrals";

const ME = "0x00000000000000000000000000000000000000a1";
const DAY = 86_400_000;
const payout = (over: Partial<PayoutSummary> = {}): PayoutSummary => ({
  rewardPerReferralG: 2_635, minReferrals: 10, minAmountG: 26_350, available: 4, availableAmountG: 10_540, blocked: null,
  rules: { minGames: 3, minDays: 2, waitHours: 48, requestEveryDays: 7, maxPaidReferrals: 20, paidWindowDays: 30 },
  pending: null, paid: { count: 0, amountG: 0 }, lastDecision: null, ...over,
});
const panel = (p: PayoutSummary, counts = { joined: 12, played: 9, verified: 7, eligible: 4 } as { joined: number; played: number | null; verified: number | null; eligible: number | null }) =>
  renderToStaticMarkup(createElement(ReferralRewards, { counts, payout: p, connected: ME, request: { status: "idle" }, onRequest: () => {}, onDone: () => {} }));

describe("the rewards panel in the Invite card", () => {
  it("lists the rules in plain words, including that rewards are reviewed and can be refused", () => {
    const html = panel(payout());
    expect(html).toContain("How referral rewards work");
    expect(html).toContain("verified with GoodDollar and have played at least 3 games on at least 2 different days");
    expect(html).toContain("Only games they start from 48 hours after joining through your link count.");
    expect(html).toContain("once every 7 days, and be paid for up to 20 friends in any 30 days");
    expect(html).toContain("Rewards are reviewed and can be refused for coordinated or fake referrals.");
    expect(html).toContain("Request payment"); // not blocked
  });

  it("while a request can't be made yet, says why and from when, instead of offering the button", () => {
    const until = Date.UTC(2026, 11, 10, 12);
    const cooldown = panel(payout({ blocked: { reason: "cooldown", until } }));
    expect(cooldown).toContain("You can request a payment once every 7 days.");
    expect(cooldown).toMatch(/You can request again on <strong>[^<]*2026<\/strong>/);
    expect(cooldown).not.toContain("Request payment</button>");
    expect(panel(payout({ blocked: { reason: "cap", until } }))).toContain("You can be paid for up to 20 referrals in any 30 days.");
  });

  it("keeps joined, played and verified as display counts, and says 'checking' rather than 0 when eligible can't be read", () => {
    const html = panel(payout(), { joined: 12, played: 9, verified: 7, eligible: null });
    expect(html).toMatch(/<dt>Joined<\/dt><dd>12<\/dd>/);
    expect(html).toMatch(/<dt>Played<\/dt><dd>9<\/dd>/);
    expect(html).toMatch(/<dt>Verified<\/dt><dd>7<\/dd>/);
    expect(html).toMatch(/<dt>Eligible<\/dt><dd>—<\/dd>/);
    expect(html).toContain("Checking your referrals…");
  });
});

describe("each invited friend's progress", () => {
  const now = Date.UTC(2026, 11, 3);
  const friend = (over: Partial<InviteeView>): InviteeView => ({
    address: "0x00000000000000000000000000000000000000b2", username: null, joinedAt: new Date(now - 5 * DAY).toISOString(),
    played: true, verified: true, payout: null, games: 0, days: 0, qualified: false, countsFrom: new Date(now - 3 * DAY).toISOString(), ...over,
  });

  it("shows games and days so far, when games start counting, and when a friend counts", () => {
    expect(inviteeProgress(friend({ games: 2, days: 1 }), now)).toEqual({ text: "2/3 games · 1/2 days", done: false });
    expect(inviteeProgress(friend({ countsFrom: new Date(now + DAY).toISOString() }), now)?.text).toMatch(/^Games count from /);
    expect(inviteeProgress(friend({ qualified: true, games: 3, days: 2 }), now)).toEqual({ text: "Counts", done: true });
    expect(inviteeProgress(friend({ qualified: true, verified: false }), now)).toEqual({ text: "Games done", done: true });
  });

  it("says nothing when it can't tell yet, or once the friend is in a request", () => {
    expect(inviteeProgress(friend({ qualified: null }), now)).toBeNull();
    expect(inviteeProgress(friend({ qualified: true, payout: "pending" }), now)).toBeNull();
    expect(inviteeProgress(friend({ qualified: undefined }), now)).toBeNull(); // an older server
  });

  it("the badge appears in the inviter's list", () => {
    const html = renderToStaticMarkup(createElement(InviteCard, {
      refLink: "https://blockslide.app/?ref=0xabc", copied: false, referral: "1 friend joined", onCopy: () => {}, onShare: () => {},
      canList: true, list: { status: "shown", invitees: [friend({ games: 1, days: 1 })] },
    }));
    expect(html).toContain("1/3 games · 1/2 days");
    expect(html).toContain("Played");
    expect(html).toContain("Verified");
  });
});
