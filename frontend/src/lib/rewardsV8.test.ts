import { describe, expect, it } from "vitest";
import { claimView, claimErrorCopy, cycleOf, isNewPlayer, resetsIn, type DailyProgressV8Raw } from "./rewardsV8";

const WEI = 10n ** 18n;
const progress = (p: Partial<DailyProgressV8Raw>): DailyProgressV8Raw => ({
  day: 0n, enabled: true, gamesToday: 0n, gamesPerReward: 7n, rewardsPaidToday: 0n, rewardsPerPlayer: 4n,
  rewardAmount: 25n * WEI, minScore: 500n, budgetLeftToday: 0n, poolBalance: 0n, earnedToday: 0n, claimedToday: 0n,
  ...p,
});
const NOW = 1_800_000_000;
const none = { count: 0n, amount: 0n, oldestExpiry: 0n };

describe("claimView: the five profile states", () => {
  it("unverified: the card asks for verification", () => {
    expect(claimView({ verified: false, progress: null, claimable: null, nowSec: NOW })).toEqual({ kind: "unverified" });
  });

  it("waiting: rewards to claim come first, with the amount and the expiry", () => {
    const v = claimView({
      verified: true, progress: progress({ earnedToday: 2n }),
      claimable: { count: 2n, amount: 50n * WEI, oldestExpiry: BigInt(NOW + 6 * 86400) }, nowSec: NOW,
    });
    expect(v).toMatchObject({ kind: "waiting", count: 2, amountG: 50, label: "Claim 50 G$ (2 rewards)", expiryLabel: "Claim within 6 days" });
  });

  it("waiting with one reward uses the single label, and 'Claim today' inside a day", () => {
    const v = claimView({
      verified: true, progress: progress({}),
      claimable: { count: 1n, amount: 25n * WEI, oldestExpiry: BigInt(NOW + 3600) }, nowSec: NOW,
    });
    expect(v).toMatchObject({ kind: "waiting", label: "Claim 25 G$", expiryLabel: "Claim today" });
  });

  it("all: every reward of the day is earned and claimed", () => {
    const v = claimView({
      verified: true, progress: progress({ earnedToday: 4n, claimedToday: 4n, rewardsPaidToday: 4n, gamesToday: 28n }),
      claimable: none, nowSec: NOW,
    });
    expect(v).toEqual({ kind: "all", rewardsPerPlayer: 4 });
  });

  it("claimed: some claimed, the rest still to unlock", () => {
    const v = claimView({
      verified: true, progress: progress({ earnedToday: 2n, claimedToday: 1n, rewardsPaidToday: 2n, gamesToday: 9n }),
      claimable: none, nowSec: NOW,
    });
    expect(v).toMatchObject({ kind: "claimed", claimedToday: 1, toUnlock: 2, gamesToNext: 5, rewardG: 25 });
  });

  it("upgrade day: 2 paid under V7 and 2 earned in V8 is the full cap, so it is 'all' once claimed", () => {
    const v = claimView({
      verified: true, progress: progress({ earnedToday: 2n, claimedToday: 2n, rewardsPaidToday: 4n, gamesToday: 28n }),
      claimable: none, nowSec: NOW,
    });
    expect(v).toEqual({ kind: "all", rewardsPerPlayer: 4 });
  });

  it("upgrade day: V7 paid counts toward the cap, so the rewards left are fewer", () => {
    const v = claimView({
      verified: true, progress: progress({ earnedToday: 1n, claimedToday: 1n, rewardsPaidToday: 3n, gamesToday: 21n }),
      claimable: none, nowSec: NOW,
    });
    expect(v).toMatchObject({ kind: "claimed", toUnlock: 1 });
  });

  it("nothing: no reward yet today, shows progress to the next one", () => {
    const v = claimView({ verified: true, progress: progress({ gamesToday: 3n }), claimable: none, nowSec: NOW });
    expect(v).toMatchObject({ kind: "nothing", gamesToNext: 4, rewardsPerPlayer: 4 });
  });
});

describe("cycleOf", () => {
  it("counts games inside the current cycle of N games", () => {
    expect(cycleOf(0, 7)).toEqual({ done: 0, of: 7 });
    expect(cycleOf(7, 7)).toEqual({ done: 7, of: 7 });
    expect(cycleOf(9, 7)).toEqual({ done: 2, of: 7 });
  });
});

describe("resetsIn and isNewPlayer", () => {
  it("counts to the 1:00 AM Lagos (UTC midnight) reset", () => {
    const t = Date.UTC(2026, 11, 18, 22, 30);
    expect(resetsIn(t)).toBe("Resets in 1h 30m");
  });
  it("New is a first play within the last 7 days", () => {
    expect(isNewPlayer(NOW - 86400, NOW)).toBe(true);
    expect(isNewPlayer(NOW - 8 * 86400, NOW)).toBe(false);
    expect(isNewPlayer(null, NOW)).toBe(false);
    expect(isNewPlayer(0, NOW)).toBe(false);
  });
});

describe("claimErrorCopy", () => {
  it("a wallet rejection says the reward is still waiting", () => {
    expect(claimErrorCopy("User rejected the request").text).toBe("No worries. Your reward is still waiting.");
  });
  it("pool low: the reward is safe and claimable again soon, not a raw error", () => {
    const c = claimErrorCopy("execution reverted: PoolBalanceLow");
    expect(c.text).toBe("Your reward is safe. Claim again soon (pool is being topped up).");
    expect(c.verify).toBeUndefined();
  });
  it("not verified: a verify prompt", () => {
    expect(claimErrorCopy("reverted: NotVerifiedHuman")).toEqual({ text: "Verify your identity to claim your rewards.", verify: true });
  });
  it("nothing to claim gets a plain line", () => {
    expect(claimErrorCopy("NothingToClaim()").text).toBe("Nothing to claim right now.");
  });
  it("an unknown error never blames the player and never shows the chain text", () => {
    const c = claimErrorCopy("boom 0xdeadbeef");
    expect(c.text).toContain("Nothing was lost");
    expect(c.text).not.toContain("boom");
  });
});
