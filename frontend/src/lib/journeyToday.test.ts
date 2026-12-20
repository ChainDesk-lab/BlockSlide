import { describe, expect, it } from "vitest";
import { blockRanges, countsRule, dayStartSecs, explainToday, firstBlockAtOrAfter, mergeGameLogs, resetTimeLabel } from "./journeyToday";

describe("countsRule", () => {
  it("states the rule with the on-chain minimum and the reset time", () => {
    expect(countsRule(500, "1:00 AM GMT+1 (00:00 UTC)")).toBe("Counts saved games scoring 500+ (verified players). Resets daily at 1:00 AM GMT+1 (00:00 UTC).");
  });
});

describe("resetTimeLabel", () => {
  // 00:00 UTC is 1:00 AM in Lagos (UTC+1) and 7:00 PM the day before in New York (EST, UTC-5 in winter).
  const winter = new Date("2026-12-20T15:30:00Z");
  it("shows UTC midnight in the player's own timezone", () => {
    expect(resetTimeLabel(winter, "Africa/Lagos", "en-US")).toBe("1:00 AM GMT+1 (00:00 UTC)");
    expect(resetTimeLabel(winter, "America/New_York", "en-US")).toBe("7:00 PM EST (00:00 UTC)");
  });
  it("uses the same UTC day before and after the player's local midnight", () => {
    expect(resetTimeLabel(new Date("2026-12-20T00:10:00Z"), "UTC", "en-US")).toBe("12:00 AM UTC (00:00 UTC)");
  });
});

describe("mergeGameLogs", () => {
  it("adds new logs and never removes a game a later read missed", () => {
    const first = mergeGameLogs(new Map(), [
      { transactionHash: "0xaa", logIndex: 1, score: 900 },
      { transactionHash: "0xbb", logIndex: 4, score: 300 },
    ]);
    const second = mergeGameLogs(first, [{ transactionHash: "0xbb", logIndex: 4, score: 300 }]);
    expect([...second.values()]).toEqual([900, 300]);
    const third = mergeGameLogs(second, [{ transactionHash: "0xcc", logIndex: 0, score: 700 }]);
    expect([...third.values()]).toEqual([900, 300, 700]);
  });
  it("skips a log with no tx hash or index rather than guessing a key", () => {
    const seen = mergeGameLogs(new Map(), [{ transactionHash: null, logIndex: 0, score: 1 }, { transactionHash: "0xdd", logIndex: null, score: 2 }]);
    expect(seen.size).toBe(0);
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

describe("blockRanges", () => {
  it("covers from..to in inclusive steps with no gaps or overlaps, the last one clipped", () => {
    expect(blockRanges(1n, 12_000n, 5_000n)).toEqual([[1n, 5_000n], [5_001n, 10_000n], [10_001n, 12_000n]]);
  });
  it("is empty when there is nothing new to read", () => {
    expect(blockRanges(10n, 9n, 5_000n)).toEqual([]);
  });
});
