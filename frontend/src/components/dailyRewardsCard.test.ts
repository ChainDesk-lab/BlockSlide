import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DailyRewardsCardView, type ClaimState } from "./DailyRewardsCardView";
import { LeaderboardTodayView } from "./LeaderboardToday";
import { claimView, type DailyProgressV8Raw } from "../lib/rewardsV8";
import type { TodayResponse } from "../lib/leaderboardToday";

const WEI = 10n ** 18n;
const NOW_MS = 1_800_000_000_000;
const NOW = NOW_MS / 1000;
const progress = (p: Partial<DailyProgressV8Raw>): DailyProgressV8Raw => ({
  day: 0n, enabled: true, gamesToday: 0n, gamesPerReward: 7n, rewardsPaidToday: 0n, rewardsPerPlayer: 4n,
  rewardAmount: 25n * WEI, minScore: 500n, budgetLeftToday: 0n, poolBalance: 0n, earnedToday: 0n, claimedToday: 0n,
  ...p,
});
const none = { count: 0n, amount: 0n, oldestExpiry: 0n };
const idle: ClaimState = { status: "idle", error: null, verify: false, claimed: null };

function card(view: ReturnType<typeof claimView>, claim: Partial<ClaimState> = {}, extra: { isEmail?: boolean } = {}) {
  return renderToStaticMarkup(createElement(DailyRewardsCardView, {
    view, claim: { ...idle, ...claim }, isEmail: extra.isEmail ?? false, canClaim: true, now: NOW_MS,
    onClaim: () => {}, onVerify: () => {},
  }));
}

describe("DailyRewardsCard: the five states", () => {
  it("unverified: asks for verification", () => {
    const html = card(claimView({ verified: false, progress: null, claimable: null, nowSec: NOW }));
    expect(html).toContain("dr-card--unverified");
    expect(html).toContain("Verify to start earning 25 G$ rewards");
  });

  it("waiting: the claim button shows the amount, with the expiry", () => {
    const view = claimView({
      verified: true, progress: progress({ earnedToday: 2n, rewardsPaidToday: 2n }),
      claimable: { count: 2n, amount: 50n * WEI, oldestExpiry: BigInt(NOW + 6 * 86400) }, nowSec: NOW,
    });
    const html = card(view);
    expect(html).toContain("Claim 50 G$ (2 rewards)");
    expect(html).toContain("Claim within 6 days");
  });

  it("all: every reward for the day is earned", () => {
    const html = card(claimView({
      verified: true, progress: progress({ earnedToday: 4n, claimedToday: 4n, rewardsPaidToday: 4n }), claimable: none, nowSec: NOW,
    }));
    expect(html).toContain("All rewards earned today. Come back tomorrow.");
  });

  it("claimed: says how many are earned and how many are still to unlock", () => {
    const html = card(claimView({
      verified: true, progress: progress({ earnedToday: 2n, claimedToday: 1n, rewardsPaidToday: 2n, gamesToday: 9n }), claimable: none, nowSec: NOW,
    }));
    expect(html).toContain("2 of 4 rewards earned today. 2 more to unlock");
  });

  it("nothing yet: asks the player to play", () => {
    const html = card(claimView({ verified: true, progress: progress({ gamesToday: 3n }), claimable: none, nowSec: NOW }));
    expect(html).toContain("unlock today");
    expect(html).toContain("4 more game");
  });
});

describe("DailyRewardsCard: claim outcomes", () => {
  const waiting = claimView({
    verified: true, progress: progress({ earnedToday: 2n, rewardsPaidToday: 2n }),
    claimable: { count: 2n, amount: 50n * WEI, oldestExpiry: BigInt(NOW + 6 * 86400) }, nowSec: NOW,
  });

  it("pool low: a calm line, the reward stays claimable, retry button", () => {
    const html = card(waiting, { status: "error", error: "Your reward is safe. Claim again soon (pool is being topped up)." });
    expect(html).toContain("Your reward is safe. Claim again soon (pool is being topped up).");
    expect(html).toContain("Try again");
    expect(html).toContain("Claim within 6 days");
    expect(html).not.toContain("PoolBalanceLow");
  });

  it("not verified: shows the verify action instead of claim", () => {
    const html = card(waiting, { status: "error", error: "Verify your identity to claim your rewards.", verify: true });
    expect(html).toContain("Verify your identity to claim your rewards.");
    expect(html).toContain("Verify identity");
  });

  it("claim success: the amount claimed", () => {
    const html = card(claimView({
      verified: true, progress: progress({ earnedToday: 2n, claimedToday: 2n, rewardsPaidToday: 2n }), claimable: none, nowSec: NOW,
    }), { status: "claimed", claimed: { count: 2, amountG: 50 } });
    expect(html).toContain("+50 G$ claimed");
    expect(html).toContain('role="status"');
  });

  it("while signing, the wallet prompt shows", () => {
    const html = card(waiting, { status: "signing" });
    expect(html).toContain("Confirm in your wallet");
  });
});

describe("Today leaderboard view", () => {
  const data: TodayResponse = {
    dayStart: "2026-12-18T00:00:00.000Z", resetsAt: "2026-12-19T00:00:00.000Z", complete: true, headBlock: 1,
    totalPlayers: 2, generatedAt: NOW_MS,
    entries: [
      { address: "0x1111111111111111111111111111111111111111", xp: "900", games: 9, claimed: 2, firstSeen: null },
      { address: "0x2222222222222222222222222222222222222222", xp: "300", games: 3, claimed: 0, firstSeen: NOW - 86400 },
    ],
    you: { address: "0x2222222222222222222222222222222222222222", xp: "300", games: 3, claimed: 0, firstSeen: NOW - 86400, rank: 2 },
  };

  it("pinned row shows the player's rank, XP, games, claimed and a New badge", () => {
    const html = renderToStaticMarkup(createElement(LeaderboardTodayView, { data, address: data.you!.address, now: NOW_MS }));
    expect(html).toContain('aria-label="Your position today"');
    expect(html).toContain("#2");
    expect(html).toContain("300 XP");
    expect(html).toContain("3 games");
    expect(html).toContain("0 claimed");
    expect(html).toContain("lbt__new");
  });

  it("the list shows the claimed column and the reset countdown", () => {
    const html = renderToStaticMarkup(createElement(LeaderboardTodayView, { data, address: null, now: NOW_MS }));
    expect(html).toContain("2 claimed");
    expect(html).toMatch(/Resets at .+ \(00:00 UTC\)/);
    expect(html).not.toContain("Lagos");
    expect(html).not.toContain("Your position today");
  });

  it("a signed-in player who has not played yet sees that", () => {
    const html = renderToStaticMarkup(createElement(LeaderboardTodayView, {
      data: { ...data, you: null }, address: "0x3333333333333333333333333333333333333333", now: NOW_MS,
    }));
    expect(html).toContain("You haven’t played today yet");
  });
});
