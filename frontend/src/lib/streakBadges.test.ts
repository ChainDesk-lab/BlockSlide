import { describe, expect, it } from "vitest";
import {
  STREAK_PROMPT_NOTE, STREAK_TIERS, claimedTiers, daysToGoCopy, nextClaimableTier, streakPromptTitle, tierStates,
} from "./streakBadges";

const none = new Set<number>();

describe("streak badges: tiers", () => {
  it("tiers are 3, 7, 14, 30", () => {
    expect([...STREAK_TIERS]).toEqual([3, 7, 14, 30]);
  });

  it("a tier is claimable exactly when the current streak reaches it", () => {
    const at = (streak: number) => tierStates(streak, none).map((t) => t.kind);
    expect(at(2)).toEqual(["locked", "locked", "locked", "locked"]);
    expect(at(3)).toEqual(["claimable", "locked", "locked", "locked"]);
    expect(at(6)).toEqual(["claimable", "locked", "locked", "locked"]);
    expect(at(7)).toEqual(["claimable", "claimable", "locked", "locked"]);
    expect(at(14)).toEqual(["claimable", "claimable", "claimable", "locked"]);
    expect(at(30)).toEqual(["claimable", "claimable", "claimable", "claimable"]);
  });

  it("locked tiers say how many days are left", () => {
    expect(tierStates(4, none)[1]).toEqual({ tier: 7, kind: "locked", daysToGo: 3 });
    expect(tierStates(29, none)[3]).toEqual({ tier: 30, kind: "locked", daysToGo: 1 });
  });

  it("a claimed tier stays claimed even after the streak resets", () => {
    const claimed = new Set([3, 7]);
    expect(tierStates(0, claimed).slice(0, 2).map((t) => t.kind)).toEqual(["claimed", "claimed"]);
    expect(tierStates(1, claimed)[2]).toEqual({ tier: 14, kind: "locked", daysToGo: 13 });
  });
});

describe("streak badges: the prompt's tier", () => {
  it("offers nothing below 3 or once every reached tier is claimed", () => {
    expect(nextClaimableTier(2, none)).toBeNull();
    expect(nextClaimableTier(9, new Set([3, 7]))).toBeNull();
  });

  it("offers the highest unclaimed reached tier, then the next lower one after each claim", () => {
    expect(nextClaimableTier(7, none)).toBe(7);
    expect(nextClaimableTier(7, new Set([7]))).toBe(3);
    expect(nextClaimableTier(16, none)).toBe(14);
    expect(nextClaimableTier(16, new Set([14]))).toBe(7);
  });

  it("copy matches the spec", () => {
    expect(streakPromptTitle(7)).toBe("7-day streak! Claim your badge");
    expect(STREAK_PROMPT_NOTE).toBe("Claim before your streak ends");
    expect(daysToGoCopy(4)).toBe("Play 4 more days");
    expect(daysToGoCopy(1)).toBe("Play 1 more day");
  });

  it("reads the wallet's held tiers from balances", () => {
    expect(claimedTiers([{ tier: 3, held: true }, { tier: 7, held: false }, { tier: 14, held: true }])).toEqual(new Set([3, 14]));
  });
});

describe("streak badges: metadata the contract's uri() points to", () => {
  it("every tier has a metadata file named <tier>.json with its art", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(process.cwd(), "public/badges/streak");
    for (const tier of STREAK_TIERS) {
      const meta = JSON.parse(readFileSync(join(dir, `${tier}.json`), "utf8"));
      expect(meta.name).toContain(`${tier}-Day Streak`);
      expect(meta.image).toBe(`https://blockslide.app/badges/streak/${tier}.svg`);
      expect(readFileSync(join(dir, `${tier}.svg`), "utf8")).toContain(`<text`);
    }
  });
});
