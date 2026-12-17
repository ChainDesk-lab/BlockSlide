import { describe, expect, it } from "vitest";
import {
  christmasDay, countNote, dailyLine, pipDayFor, streakView, toDailyView, trackStops, watDate, type DailyProgressRaw,
} from "./dailyReward";

const E18 = 10n ** 18n;
const raw = (o: Partial<DailyProgressRaw> = {}): DailyProgressRaw => ({
  day: 20804n, enabled: true, gamesToday: 0n, gamesPerReward: 7n, rewardsPaidToday: 0n, rewardsPerPlayer: 4n,
  rewardAmount: 25n * E18, minScore: 500n, budgetLeftToday: 2500n * E18, poolBalance: 21782n * E18, ...o,
});

describe("toDailyView", () => {
  it("converts chain values: G$ amounts from 18 decimals, rewards left, payable", () => {
    const d = toDailyView(raw({ gamesToday: 4n, rewardsPaidToday: 1n }));
    expect(d).toMatchObject({ gamesToday: 4, gamesPerReward: 7, rewardG: 25, minScore: 500, rewardsLeft: 3, cycleGames: 4, payable: true });
  });

  it("a full cycle shows 7 of 7; the next game starts a new cycle", () => {
    expect(toDailyView(raw({ gamesToday: 7n })).cycleGames).toBe(7);
    expect(toDailyView(raw({ gamesToday: 8n })).cycleGames).toBe(1);
    expect(toDailyView(raw({ gamesToday: 14n })).cycleGames).toBe(7);
  });

  it("not payable when the day's budget or the pool can't cover a reward; rewards left never negative", () => {
    expect(toDailyView(raw({ budgetLeftToday: 24n * E18 })).payable).toBe(false);
    expect(toDailyView(raw({ poolBalance: 0n })).payable).toBe(false);
    expect(toDailyView(raw({ enabled: false })).payable).toBe(false);
    expect(toDailyView(raw({ rewardsPaidToday: 6n })).rewardsLeft).toBe(0);
  });
});

describe("dailyLine", () => {
  it("matches the requested copy", () => {
    expect(dailyLine(toDailyView(raw({ gamesToday: 4n, rewardsPaidToday: 1n })))).toBe("4/7 games today · 3 rewards left · 25 G$ each");
  });

  it("past the first cycle: the real count and the progress to the next reward", () => {
    expect(dailyLine(toDailyView(raw({ gamesToday: 9n, rewardsPaidToday: 1n })))).toBe(
      "9 games today · 2/7 to next reward · 3 rewards left · 25 G$ each",
    );
  });

  it("singular reward", () => {
    expect(dailyLine(toDailyView(raw({ rewardsPaidToday: 3n })))).toContain("1 reward left");
  });
});

describe("countNote", () => {
  it("unverified first, then under the minimum score, else nothing", () => {
    expect(countNote(900, 500, false)).toMatch(/Verify your identity/);
    expect(countNote(300, 500, true)).toBe("Score 500+ to count toward today's reward");
    expect(countNote(500, 500, true)).toBeNull();
  });
});

describe("trackStops", () => {
  it("seven stops; the seventh is the reward; done follows the cycle", () => {
    const stops = trackStops(toDailyView(raw({ gamesToday: 4n })));
    expect(stops).toHaveLength(7);
    expect(stops.filter((s) => s.done).map((s) => s.index)).toEqual([1, 2, 3, 4]);
    expect(stops[6]).toMatchObject({ index: 7, reward: true, done: false });
  });
});

describe("streakView", () => {
  const now = 1_800_000_000;
  it("active within 48 hours, with the keep-until time", () => {
    const s = streakView(5n, BigInt(now - 3600), now);
    expect(s).toEqual({ days: 5, active: true, keepUntil: now - 3600 + 48 * 3600 });
  });

  it("paused after 48 hours; zero when never played", () => {
    expect(streakView(5n, BigInt(now - 49 * 3600), now)).toMatchObject({ days: 5, active: false, keepUntil: null });
    expect(streakView(0n, 0n, now)).toEqual({ days: 0, active: false, keepUntil: null });
  });
});

describe("Christmas day in WAT", () => {
  it("WAT is UTC+1: 23:30 UTC on 24 Dec is already 25 Dec in Lagos", () => {
    expect(watDate(new Date("2026-12-24T23:30:00Z"))).toBe("2026-12-25");
    expect(watDate(new Date("2026-12-24T22:59:00Z"))).toBe("2026-12-24");
  });

  it("shows only on 25 Dec WAT; ?pipDate overrides for previews", () => {
    expect(christmasDay(new Date("2026-12-24T23:30:00Z"), null)).toBe(true);
    expect(christmasDay(new Date("2026-12-25T10:00:00Z"), null)).toBe(true);
    expect(christmasDay(new Date("2026-12-26T10:00:00Z"), null)).toBe(false);
    expect(christmasDay(new Date("2026-12-20T10:00:00Z"), "2026-12-25")).toBe(true);
    expect(christmasDay(new Date("2026-12-25T10:00:00Z"), "garbage")).toBe(true);
    expect(pipDayFor(new Date("2026-12-20T10:00:00Z"), "2026-12-25")).toBe("2026-12-25");
  });
});
