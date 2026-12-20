import { describe, expect, it } from "vitest";
import { countsRule, dayStartSecs, explainToday, firstBlockAtOrAfter } from "./journeyToday";

describe("countsRule", () => {
  it("states the rule with the on-chain minimum and the reset time", () => {
    expect(countsRule(500)).toBe("Counts saved games scoring 500+ (verified players). Resets daily at 1:00 AM.");
  });
});

describe("dayStartSecs", () => {
  it("is UTC midnight of the contract day", () => {
    expect(dayStartSecs(20_000)).toBe(1_728_000_000);
  });
});

describe("explainToday", () => {
  it("explains nothing when there were no games", () => {
    expect(explainToday({ games: [], counted: 0, minScore: 500, verified: true }).reasons).toEqual([]);
  });

  it("counts games at or above the minimum and explains the rest", () => {
    const r = explainToday({ games: [{ score: 900 }, { score: 300 }, { score: 120 }], counted: 1, minScore: 500, verified: true });
    expect(r.underMin).toBe(2);
    expect(r.reasons).toEqual(["2 games under 500 today"]);
  });

  it("says to verify when the player is unverified and the game scored enough", () => {
    const r = explainToday({ games: [{ score: 700 }, { score: 800 }], counted: 0, minScore: 500, verified: false });
    expect(r.unverified).toBe(2);
    expect(r.reasons).toEqual(["2 games today: verify to start counting"]);
  });

  it("uses the singular for one game", () => {
    const r = explainToday({ games: [{ score: 40 }], counted: 0, minScore: 500, verified: true });
    expect(r.reasons).toEqual(["1 game under 500 today"]);
  });

  it("reports games the chain didn't count for a verified player, without guessing a cause", () => {
    const r = explainToday({ games: [{ score: 700 }, { score: 800 }], counted: 1, minScore: 500, verified: true });
    expect(r.unverified).toBe(0);
    expect(r.reasons).toEqual(["1 game the chain didn't count today"]);
  });
});

describe("firstBlockAtOrAfter", () => {
  // Blocks every second from 1_000: block n has timestamp 1_000 + n.
  const timeOf = async (n: bigint) => 1_000 + Number(n);

  it("finds the first block at or after the target", async () => {
    expect(await firstBlockAtOrAfter(1_250, 0n, 10_000n, timeOf)).toBe(250n);
  });

  it("returns the block itself when it matches exactly", async () => {
    expect(await firstBlockAtOrAfter(1_000, 0n, 10n, timeOf)).toBe(0n);
  });

  it("returns null when nothing in range is at or after the target", async () => {
    expect(await firstBlockAtOrAfter(9_999, 0n, 10n, timeOf)).toBeNull();
  });
});
