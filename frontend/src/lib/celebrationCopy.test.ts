import { describe, expect, it } from "vitest";
import { TIER_LINES, renderLine, celebrationLine, pickFresh, RECENT_LIMIT, type Tier } from "./celebration";
import { countUpValue } from "./countUp";
import { savedRunOf } from "./submitRecovery";

const TIERS: Tier[] = ["best", "better", "lower"];
const EMOJI = /\p{Extended_Pictographic}/u;

describe("celebration copy", () => {
  it("has at least 10 lines per tier, all different", () => {
    for (const t of TIERS) expect(TIER_LINES[t].length).toBeGreaterThanOrEqual(10);
    for (const t of TIERS) expect(new Set(TIER_LINES[t].map((l) => l.text)).size).toBe(TIER_LINES[t].length);
  });

  it("uses no emojis in any line", () => {
    for (const t of TIERS) for (const l of TIER_LINES[t]) expect(l.text).not.toMatch(EMOJI);
  });

  it("every placeholder is one renderLine fills in: no braces survive", () => {
    const ctx = { score: 4820, tile: 512, moves: 388, delta: 1240 };
    for (const t of TIERS) for (const l of TIER_LINES[t]) expect(renderLine(l.text, ctx)).not.toMatch(/[{}]/);
  });

  it("some lines celebrate effort with the score, tile and moves", () => {
    for (const t of TIERS) {
      const withNumbers = TIER_LINES[t].filter((l) => /\{(score|tile|moves|delta)\}/.test(l.text));
      expect(withNumbers.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("renders the example lines with real numbers and formatting", () => {
    expect(renderLine("New best! {tile} tile in {moves} moves. That's focus!", { score: 4820, tile: 512, moves: 388, delta: 0 }))
      .toBe("New best! 512 tile in 388 moves. That's focus!");
    expect(renderLine("You beat your last run by {delta}. Keep climbing!", { score: 2400, tile: 256, moves: 120, delta: 1240 }))
      .toBe("You beat your last run by 1,240. Keep climbing!");
  });

  it("leaves unknown placeholders alone rather than inventing a value", () => {
    expect(renderLine("Hello {name}", { score: 1, tile: 2, moves: 3, delta: 0 })).toBe("Hello {name}");
  });

  it("never repeats one of the last RECENT_LIMIT lines, for every tier, across many seeds", () => {
    for (const t of TIERS) {
      const recent: string[] = [];
      for (let seed = 0; seed < 200; seed++) {
        const line = celebrationLine({ tier: t, allDone: false, recent: recent.slice(-RECENT_LIMIT), seed });
        expect(recent.slice(-RECENT_LIMIT)).not.toContain(line.text);
        recent.push(line.text);
      }
    }
  });

  it("pickFresh only falls back to recent lines when the whole pool is recent", () => {
    const pool = ["a", "b", "c"];
    expect(pickFresh(pool, ["a", "b"], 0)).toBe("c");
  });
});

describe("count-up", () => {
  it("starts at 0, lands exactly on the target, and never overshoots", () => {
    expect(countUpValue(0, 520, 4820)).toBe(0);
    expect(countUpValue(520, 520, 4820)).toBe(4820);
    expect(countUpValue(9999, 520, 4820)).toBe(4820);
    for (let t = 0; t <= 520; t += 20) {
      const v = countUpValue(t, 520, 4820);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(4820);
    }
  });
  it("moves up over time (eased out)", () => {
    expect(countUpValue(130, 520, 1000)).toBeLessThan(countUpValue(260, 520, 1000));
    expect(countUpValue(260, 520, 1000)).toBeLessThan(countUpValue(390, 520, 1000));
  });
});

describe("the run a success carries to the celebration", () => {
  it("takes score, tile and moves from the pending record, so every route agrees", () => {
    expect(savedRunOf({ score: "4820", highestTile: 512, moves: 388 })).toEqual({ score: 4820, highestTile: 512, moves: 388 });
  });
  it("is zeros, not NaN, for an old record without them", () => {
    expect(savedRunOf({})).toEqual({ score: 0, highestTile: 0, moves: 0 });
  });
});
