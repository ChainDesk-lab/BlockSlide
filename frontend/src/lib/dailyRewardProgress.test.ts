import { describe, expect, it } from "vitest";
import { dailyProgressView, formatG, type DailyProgressRaw } from "./dailyRewardProgress";

const G = 10n ** 18n;
const base: DailyProgressRaw = {
  day: 20000n, enabled: true, gamesToday: 0n, gamesPerReward: 7n, rewardsPaidToday: 0n, rewardsPerPlayer: 2n,
  rewardAmount: 25n * G, minScore: 500n, budgetLeftToday: 2_500n * G, poolBalance: 21_822n * G,
};
const at = (over: Partial<DailyProgressRaw>) => dailyProgressView({ ...base, ...over });

describe("formatG", () => {
  it("shows whole amounts without decimals and fractions to two places", () => {
    expect(formatG(25n * G)).toBe("25");
    expect(formatG(2_500n * G)).toBe("2,500");
    expect(formatG(G / 2n)).toBe("0.50");
    expect(formatG(1_234n * G + G / 4n)).toBe("1,234.25");
  });
});

describe("the game screen numbers", () => {
  it("counts games into the 7-game cycle and says how many are left", () => {
    const v = at({ gamesToday: 3n });
    expect(v.gamesToday).toBe(3);
    expect(v.intoCycle).toBe(3);
    expect(v.untilNextReward).toBe(4);
    expect(v.headline).toBe("3/7 games today: 4 more for 25 G$");
  });

  it("starts a new cycle after a reward, and shows what's left of today's cap", () => {
    const v = at({ gamesToday: 7n, rewardsPaidToday: 1n });
    expect(v.intoCycle).toBe(0);
    expect(v.untilNextReward).toBe(7);
    expect(v.rewardsLeftToday).toBe(1);
    expect(v.headline).toBe("0/7 games today: 7 more for 25 G$");
  });

  it("says the day's rewards are done once the cap is reached", () => {
    const v = at({ gamesToday: 21n, rewardsPaidToday: 2n });
    expect(v.rewardsLeftToday).toBe(0);
    expect(v.headline).toBe("Today's rewards are done: 21 games played");
  });

  it("shows the smaller of today's budget and the pool, and flags an empty pool", () => {
    const low = at({ budgetLeftToday: 10n * G, poolBalance: 21_822n * G });
    expect(low.poolLeftText).toBe("10 G$");
    expect(low.poolEmpty).toBe(true);
    const pool = at({ budgetLeftToday: 2_500n * G, poolBalance: 40n * G });
    expect(pool.poolLeftText).toBe("40 G$");
    expect(pool.poolEmpty).toBe(false);
    const none = at({ poolBalance: 0n });
    expect(none.poolEmpty).toBe(true);
  });

  it("is hidden when the daily reward is switched off", () => {
    expect(at({ enabled: false }).visible).toBe(false);
    expect(at({ enabled: true }).visible).toBe(true);
  });
});

describe("the explainer copy", () => {
  it("states the threshold, the cap, the minimum score and the UTC reset", () => {
    const text = at({}).explainer;
    expect(text).toContain("Every 7th game");
    expect(text).toContain("score 500 or more");
    expect(text).toContain("25 G$");
    expect(text).toContain("up to 2 rewards a day (50 G$)");
    expect(text).toContain("resets at 00:00 UTC");
    expect(text).toContain("A game still counts when the pool is empty");
  });

  it("reads the cap and the amount from the contract, so a config change shows up without a frontend change", () => {
    // dailyRewardsPerPlayer was changed on-chain from 2 to 4 (setDailyRewardConfig).
    const text = at({ rewardsPerPlayer: 4n }).explainer;
    expect(text).toContain("up to 4 rewards a day (100 G$)");
    expect(text).not.toContain("up to 2 rewards");
    expect(at({ rewardsPerPlayer: 4n }).rewardsPerPlayer).toBe(4);
    expect(at({ rewardAmount: 30n * G }).rewardText).toBe("30 G$");
    expect(at({ gamesPerReward: 5n }).headline).toBe("0/5 games today: 5 more for 25 G$");
  });
});
