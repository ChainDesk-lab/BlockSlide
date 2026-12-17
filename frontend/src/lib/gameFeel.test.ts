import { describe, expect, it } from "vitest";
import {
  EMPTY_PROGRESS, PIP_SRC, isGameFeelV2, journeyStops, nextStop, parseProgress, pickResultMood, recordGame,
} from "./gameFeel";

describe("isGameFeelV2", () => {
  it("is on by default and off only for explicit off values", () => {
    expect(isGameFeelV2(undefined)).toBe(true);
    expect(isGameFeelV2("true")).toBe(true);
    expect(isGameFeelV2("")).toBe(true);
    for (const off of ["false", "0", "off", "no", " FALSE "]) expect(isGameFeelV2(off)).toBe(false);
  });
});

describe("pickResultMood", () => {
  it("wow for a 2048 or a 1024+ tile, cheer for a new best, soft otherwise", () => {
    expect(pickResultMood({ won: true, highestTile: 2048, newBest: false })).toBe("wow");
    expect(pickResultMood({ won: false, highestTile: 1024, newBest: false })).toBe("wow");
    expect(pickResultMood({ won: false, highestTile: 512, newBest: true })).toBe("cheer");
    expect(pickResultMood({ won: false, highestTile: 256, newBest: false })).toBe("soft");
  });

  it("every mood has a Pip SVG", () => {
    expect(Object.values(PIP_SRC).every((s) => s.startsWith("/pip/") && s.endsWith(".svg"))).toBe(true);
  });
});

describe("recordGame", () => {
  it("first game is never a new best; later higher scores are", () => {
    const first = recordGame(EMPTY_PROGRESS, { score: 4000, highestTile: 256, moveCount: 90 });
    expect(first.newBest).toBe(false);
    expect(first.progress).toMatchObject({ games: 1, bestScore: 4000, bestTile: 256 });
    const second = recordGame(first.progress, { score: 4820, highestTile: 512, moveCount: 120 });
    expect(second.newBest).toBe(true);
    expect(second.prevBestScore).toBe(4000);
    expect(second.progress).toMatchObject({ games: 2, bestScore: 4820, bestTile: 512 });
  });

  it("a worse game keeps the bests and is not a new best", () => {
    const a = recordGame(EMPTY_PROGRESS, { score: 5000, highestTile: 512, moveCount: 100 }).progress;
    const b = recordGame(a, { score: 800, highestTile: 128, moveCount: 30 });
    expect(b.newBest).toBe(false);
    expect(b.progress).toMatchObject({ games: 2, bestScore: 5000, bestTile: 512 });
  });

  it("the same finished game recorded twice (e.g. after a reload) counts once", () => {
    const once = recordGame(EMPTY_PROGRESS, { score: 300, highestTile: 64, moveCount: 20 });
    const again = recordGame(once.progress, { score: 300, highestTile: 64, moveCount: 20 });
    expect(again.recorded).toBe(false);
    expect(again.progress).toEqual(once.progress);
  });
});

describe("parseProgress", () => {
  it("returns empty progress for missing or corrupt storage", () => {
    expect(parseProgress(null)).toEqual(EMPTY_PROGRESS);
    expect(parseProgress("not json")).toEqual(EMPTY_PROGRESS);
    expect(parseProgress(JSON.stringify({ games: -3, bestScore: "x", bestTile: 64 }))).toEqual({
      games: 0, bestScore: 0, bestTile: 64, lastKey: null,
    });
  });
});

describe("journeyStops", () => {
  it("marks stops done from the device's own bests, in order", () => {
    const stops = journeyStops({ games: 3, bestScore: 2400, bestTile: 256, lastKey: null });
    expect(stops.map((s) => [s.id, s.done])).toEqual([
      ["first-game", true],
      ["tile-128", true],
      ["score-2000", true],
      ["tile-256", true],
      ["tile-512", false],
      ["tile-1024", false],
      ["tile-2048", false],
    ]);
    expect(nextStop(stops)?.label).toBe("Reach 512");
  });

  it("with no games, the next stop is the first game; with everything done there is none", () => {
    expect(nextStop(journeyStops(EMPTY_PROGRESS))?.id).toBe("first-game");
    const all = journeyStops({ games: 9, bestScore: 99999, bestTile: 2048, lastKey: null });
    expect(nextStop(all)).toBeNull();
    expect(all.find((s) => s.id === "tile-1024")?.label).toBe("Reach 1,024");
  });
});
