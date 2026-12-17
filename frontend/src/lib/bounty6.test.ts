import { describe, expect, it } from "vitest";
import { bounties, getBountyStatus } from "../config/bounties";
import { dayStarts } from "./bountyActivity";

const b5 = bounties.find((b) => b.id === "bounty-5")!;
const b6 = bounties.find((b) => b.id === "bounty-6")!;

describe("Bounty 6", () => {
  it("runs 18 Dec 2026, 12:00 WAT (11:00 UTC) to 25 Dec 2026, 12:00 WAT: seven days", () => {
    expect(b6.startTime).toBe("2026-12-18T11:00:00Z");
    expect(b6.endTime).toBe("2026-12-25T11:00:00Z");
    expect(b6.displayEndTime).toBe("2026-12-25T10:59:00Z");
    expect(Date.parse(b6.endTime) - Date.parse(b6.startTime)).toBe(7 * 24 * 3600 * 1000);
  });

  it("copies Bounty 5's rules and categories", () => {
    // Same rules as Bounty 5; the pool amounts are scaled and checked in the prize test below.
    expect(b6.categories?.shoppers?.minPurchases).toBe(b5.categories?.shoppers?.minPurchases);
    expect(b6.categories?.dailyPlayers?.consecutiveDays).toBe(b5.categories?.dailyPlayers?.consecutiveDays);
    expect(b6.categories?.dailyLeaderboard).toBe(b5.categories?.dailyLeaderboard);
    expect(b6.rules).toEqual(b5.rules);
    expect(b6.eligibility).toEqual(b5.eligibility);
    expect(b6.dayHours).toBe(b5.dayHours);
    expect(b6.exactWindow).toBe(b5.exactWindow);
    expect(b6.excludeTeam).toBe(b5.excludeTeam);
    expect(b6.verifiedAtEnd).toBe(b5.verifiedAtEnd);
  });

  it("the prize pool is 300,000 G$ and its parts add up to it", () => {
    const top5 = b6.prizeTable!.reduce((sum, p) => sum + (p.g ?? 0), 0);
    expect(top5).toBe(190_000);
    expect(top5 + b6.categories!.shoppers!.poolG + b6.categories!.dailyPlayers!.poolG).toBe(300_000);
    expect(b6.prizes).toBe("300,000 G$");
  });

  it("is upcoming before 18 Dec, live from the start, and ended after 25 Dec", () => {
    expect(getBountyStatus(b6, new Date("2026-12-17T12:00:00Z"))).toBe("upcoming");
    expect(getBountyStatus(b6, new Date("2026-12-18T11:00:00Z"))).toBe("live");
    expect(getBountyStatus(b6, new Date("2026-12-20T09:00:00Z"))).toBe("live");
    expect(getBountyStatus(b6, new Date("2026-12-25T11:00:01Z"))).toBe("ended");
    expect(getBountyStatus(b6, new Date("2026-12-25T10:59:00Z"))).toBe("live");
  });

  it("Bounty 5 is past on 17 Dec, so Bounty 6 is the featured (not ended) bounty", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    expect(getBountyStatus(b5, now)).toBe("ended");
    const featured = bounties.find((b) => getBountyStatus(b, now) !== "ended");
    expect(featured?.id).toBe("bounty-6");
  });

  it("buckets the daily board into seven noon-to-noon days", () => {
    const starts = dayStarts(b6.startTime, b6.endTime, b6.dayHours ?? 24).map((t) => new Date(t).toISOString());
    expect(starts).toEqual([
      "2026-12-18T11:00:00.000Z",
      "2026-12-19T11:00:00.000Z",
      "2026-12-20T11:00:00.000Z",
      "2026-12-21T11:00:00.000Z",
      "2026-12-22T11:00:00.000Z",
      "2026-12-23T11:00:00.000Z",
      "2026-12-24T11:00:00.000Z",
      "2026-12-25T11:00:00.000Z",
    ]);
  });
});
