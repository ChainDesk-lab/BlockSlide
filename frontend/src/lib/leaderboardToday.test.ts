import { describe, expect, it } from "vitest";
import { aggregateToday, dedupeLogs, nextResetMs, rankOf, utcDayStartMs, type TodayLog } from "./leaderboardToday";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);
const C = "0x" + "c".repeat(40);

const log = (block: number, logIndex: number, player: string, amount = 0n): TodayLog =>
  ({ block: BigInt(block), logIndex, player, amount });

describe("day boundary", () => {
  it("the day starts at UTC midnight, which is 1:00 AM in Lagos", () => {
    const t = Date.UTC(2026, 11, 18, 14, 30);
    expect(utcDayStartMs(t)).toBe(Date.UTC(2026, 11, 18));
    expect(nextResetMs(t)).toBe(Date.UTC(2026, 11, 19));
  });
});

describe("dedupeLogs", () => {
  it("drops a log that was read twice (same block and log index)", () => {
    const out = dedupeLogs([log(10, 0, A, 5n), log(10, 0, A, 5n), log(10, 1, A, 5n)]);
    expect(out).toHaveLength(2);
  });
});

describe("aggregateToday", () => {
  it("sums XP, counts games, and ranks by XP then address", () => {
    const xp = [log(10, 0, A, 100n), log(11, 0, A, 50n), log(12, 0, B, 150n), log(13, 0, C, 150n)];
    const scores = [log(10, 1, A), log(11, 1, A), log(12, 1, B), log(13, 1, C)];
    const out = aggregateToday(xp, scores);
    // A, B and C all have 150 XP; ties sort by address (A < B < C).
    expect(out.map((e) => e.address)).toEqual([A, B, C]);
    const a = out.find((e) => e.address === A)!;
    expect(a.xp).toBe("150");
    expect(a.games).toBe(2);
  });

  it("orders by XP, most first", () => {
    const out = aggregateToday([log(1, 0, A, 10n), log(2, 0, B, 99n)], [log(1, 1, A), log(2, 1, B)]);
    expect(out.map((e) => e.address)).toEqual([B, A]);
  });

  it("does not count a duplicated score log twice", () => {
    const out = aggregateToday([], [log(5, 0, A), log(5, 0, A)]);
    expect(out[0].games).toBe(1);
  });

  it("attaches firstSeen when known and null when not", () => {
    const out = aggregateToday([log(1, 0, A, 10n)], [], new Map([[A, 1_700_000_000]]));
    expect(out[0].firstSeen).toBe(1_700_000_000);
    const none = aggregateToday([log(1, 0, B, 10n)], []);
    expect(none[0].firstSeen).toBeNull();
  });

  it("counts rewards claimed today per player from DailyRewardsClaimed (count, any earned day)", () => {
    const claims = [log(20, 0, A, 2n), log(21, 0, A, 1n), log(22, 0, B, 1n)];
    const out = aggregateToday([log(1, 0, A, 10n)], [], new Map(), claims);
    const a = out.find((e) => e.address === A)!;
    expect(a.claimed).toBe(3);
    expect(out.find((e) => e.address === B)?.claimed).toBe(1);
  });

  it("a claim-only player still appears in today's list", () => {
    const out = aggregateToday([], [], new Map(), [log(3, 0, C, 1n)]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ address: C, games: 0, claimed: 1 });
  });

  it("lowercases addresses so a checksummed player matches", () => {
    const out = aggregateToday([log(1, 0, A.toUpperCase().replace("0X", "0x"), 10n)], []);
    expect(out[0].address).toBe(A);
  });
});

describe("rankOf", () => {
  const entries = aggregateToday([log(1, 0, A, 30n), log(2, 0, B, 20n)], []);
  it("gives the 1-based place of a player who has played today", () => {
    expect(rankOf(entries, B)).toBe(2);
    expect(rankOf(entries, B.toUpperCase().replace("0X", "0x"))).toBe(2);
  });
  it("is null for a player who has not played today, or no wallet", () => {
    expect(rankOf(entries, C)).toBeNull();
    expect(rankOf(entries, null)).toBeNull();
  });
});
