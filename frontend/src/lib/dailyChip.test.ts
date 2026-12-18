import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dailyCardHref, dailyChipState } from "./dailyChip";
import { DailyChipView } from "../components/DailyChip";
import type { DailyProgressV8Raw } from "./rewardsV8";
import type { DailyChipState } from "./dailyChip";

const WEI = 10n ** 18n;
const NOW = 1_800_000_000;
const ADDR = "0x2222222222222222222222222222222222222222";
const progress = (p: Partial<DailyProgressV8Raw>): DailyProgressV8Raw => ({
  day: 0n, enabled: true, gamesToday: 0n, gamesPerReward: 7n, rewardsPaidToday: 0n, rewardsPerPlayer: 4n,
  rewardAmount: 25n * WEI, minScore: 500n, budgetLeftToday: 0n, poolBalance: 0n, earnedToday: 0n, claimedToday: 0n,
  ...p,
});
const none = { count: 0n, amount: 0n, oldestExpiry: 0n };
const oneWaiting = { count: 1n, amount: 25n * WEI, oldestExpiry: BigInt(NOW + 6 * 86400) };

describe("dailyChipState", () => {
  it("hidden when the player is not verified", () => {
    expect(dailyChipState({ verified: false, progress: progress({ gamesToday: 3n }), claimable: oneWaiting, nowSec: NOW })).toEqual({ kind: "hidden" });
  });

  it("progress: 3 of 7 games today reads 3/7", () => {
    expect(dailyChipState({ verified: true, progress: progress({ gamesToday: 3n }), claimable: none, nowSec: NOW }))
      .toEqual({ kind: "progress", done: 3, of: 7 });
  });

  it("progress: zero games reads 0/7", () => {
    expect(dailyChipState({ verified: true, progress: progress({}), claimable: none, nowSec: NOW }))
      .toEqual({ kind: "progress", done: 0, of: 7 });
  });

  it("progress: after a claim, the bar keeps counting the cycle", () => {
    expect(dailyChipState({ verified: true, progress: progress({ gamesToday: 9n, claimedToday: 1n, earnedToday: 1n, rewardsPaidToday: 1n }), claimable: none, nowSec: NOW }))
      .toEqual({ kind: "progress", done: 2, of: 7 });
  });

  it("claim: a waiting reward shows Claim 25 G$", () => {
    expect(dailyChipState({ verified: true, progress: progress({ gamesToday: 7n, earnedToday: 1n, rewardsPaidToday: 1n }), claimable: oneWaiting, nowSec: NOW }))
      .toEqual({ kind: "claim", amountG: 25, label: "Claim 25 G$" });
  });

  it("claim wins over progress when rewards are waiting", () => {
    const s = dailyChipState({ verified: true, progress: progress({ gamesToday: 3n }), claimable: oneWaiting, nowSec: NOW });
    expect(s.kind).toBe("claim");
  });

  it("done: the daily cap is used up", () => {
    expect(dailyChipState({ verified: true, progress: progress({ gamesToday: 28n, earnedToday: 4n, claimedToday: 4n, rewardsPaidToday: 4n }), claimable: none, nowSec: NOW }))
      .toEqual({ kind: "done", of: 4 });
  });
});

describe("DailyChipView", () => {
  const html = (state: DailyChipState) =>
    renderToStaticMarkup(createElement(DailyChipView, { state, address: ADDR, onOpenJourney: () => {} }));

  it("progress: '3/7 today' with a 7-segment bar, 3 filled, as a button that opens the journey", () => {
    const out = html({ kind: "progress", done: 3, of: 7 });
    expect(out).toContain("3/7 today");
    expect(out).toMatch(/<button type="button" class="dchip"/);
    expect(out.match(/seg-bar__seg /g)?.length).toBe(7);
    expect(out.match(/seg-bar__seg--on/g)?.length).toBe(3);
    expect(out).toContain('aria-label="3 of 7 games toward today');
  });

  it("claim: a link to the profile's Daily Rewards card with the amount", () => {
    const out = html({ kind: "claim", amountG: 25, label: "Claim 25 G$" });
    expect(out).toContain("Claim 25 G$");
    expect(out).toContain(`href="${dailyCardHref(ADDR)}"`);
    expect(out).toContain(`/profile/${ADDR}#daily-rewards`);
    expect(out).toContain("dchip--claim");
    expect(out).toMatch(/<a [^>]*class="dchip dchip--claim"/);
    expect(out).not.toContain("<button");
  });

  it("done: the cap is used up, so it says all rewards are earned (no bar), and still opens the journey", () => {
    const out = html({ kind: "done", of: 4 });
    expect(out).toContain("All 4 rewards earned today");
    expect(out).not.toContain("Done for today");
    expect(out).toMatch(/<button type="button" class="dchip dchip--done"/);
    expect(out).toContain("Open your journey");
    expect(out).not.toContain("seg-bar__seg");
  });

  it("hidden renders nothing", () => {
    expect(html({ kind: "hidden" })).toBe("");
  });
});
