import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REWIND_CREDIT_COST, REWIND_MIN_MOVES_BACK } from "../config/rewind";
import { initGame, type Direction, type GameState } from "./gameLogic";
import { chargeRewind, rewindOffer, rewindTarget } from "./rewind";
import { countedRng, moveWithUndo, type CountedRng } from "./undoHistory";

describe("rewindTarget", () => {
  it("halfway, but at least the minimum moves back", () => {
    expect(REWIND_MIN_MOVES_BACK).toBe(10);
    expect(rewindTarget(9)).toBeNull();
    expect(rewindTarget(10)).toBe(0); // halfway is 5, but that is only 5 back: 10 back wins
    expect(rewindTarget(15)).toBe(5);
    expect(rewindTarget(30)).toBe(15);
    expect(rewindTarget(41)).toBe(20);
    expect(rewindTarget(200)).toBe(100);
  });
});

describe("rewindOffer", () => {
  const base = { moveCount: 30, usedThisGame: false, hasCheckpoint: true, credits: 2n, pendingCharges: 0 };
  it("needs an unused rewind, a checkpoint, and credits for the whole cost", () => {
    expect(rewindOffer(base)).toBe(true);
    expect(rewindOffer({ ...base, usedThisGame: true })).toBe(false);
    expect(rewindOffer({ ...base, hasCheckpoint: false })).toBe(false);
    expect(rewindOffer({ ...base, credits: 1n })).toBe(false);
    expect(rewindOffer({ ...base, credits: null })).toBe(false);
    expect(rewindOffer({ ...base, moveCount: 5 })).toBe(false);
  });
  it("after a failed first charge, only the rest is needed", () => {
    expect(rewindOffer({ ...base, credits: 1n, pendingCharges: 1 })).toBe(true);
  });
});

describe("chargeRewind (the charge-failure path)", () => {
  it("pays one credit per transaction and is done when all confirm", async () => {
    const spend = vi.fn(async () => true);
    const r = await chargeRewind({ alreadyCharged: 0, spend });
    expect(r).toEqual({ done: true, charged: REWIND_CREDIT_COST });
    expect(spend).toHaveBeenCalledTimes(REWIND_CREDIT_COST);
  });

  it("a failed second charge stops, keeps the first credit paid, and does not report done", async () => {
    const outcomes = [true, false];
    const spend = vi.fn(async () => outcomes.shift() ?? false);
    const r = await chargeRewind({ alreadyCharged: 0, spend });
    expect(r).toEqual({ done: false, charged: 1 });
    expect(spend).toHaveBeenCalledTimes(2);
  });

  it("a retry pays only the remaining credit", async () => {
    const spend = vi.fn(async () => true);
    const r = await chargeRewind({ alreadyCharged: 1, spend });
    expect(r).toEqual({ done: true, charged: 2 });
    expect(spend).toHaveBeenCalledTimes(1);
  });

  it("a failed first charge pays nothing", async () => {
    const spend = vi.fn(async () => false);
    expect(await chargeRewind({ alreadyCharged: 0, spend })).toEqual({ done: false, charged: 0 });
    expect(spend).toHaveBeenCalledTimes(1);
  });
});

describe("snapshot restore is exact (board, score and PRNG)", () => {
  const seed = "0x" + "3c".repeat(32);
  // A fixed cycle of moves, long enough to reach 30 real moves (no-op moves do not count).
  const dirs: Direction[] = Array.from({ length: 400 }, (_, i) => (["left", "up", "right", "down", "up", "left"] as Direction[])[i % 6]);

  /** Play `dirs` the way useGame does, keeping a checkpoint per move count. */
  function playWithCheckpoints(upTo: number) {
    const { state: start } = initGame(seed);
    let counted: CountedRng = countedRng(seed);
    let s: GameState = start;
    const cps = new Map<number, { state: GameState; rngCalls: number }>([[0, { state: start, rngCalls: 0 }]]);
    for (const d of dirs) {
      if (s.moveCount >= upTo) break;
      const r = moveWithUndo(s, d, counted);
      s = r.next;
      if (r.snapshot) cps.set(s.moveCount, { state: s, rngCalls: counted.calls() });
    }
    return { state: s, cps };
  }

  it("rewinding then playing on matches a fresh replay of the same moves", () => {
    const { state: before, cps } = playWithCheckpoints(30);
    expect(before.moveCount).toBe(30);
    const target = rewindTarget(before.moveCount);
    expect(target).toBe(15);
    expect(target).not.toBeNull();
    const cp = cps.get(target!);
    expect(cp).toBeDefined();

    // The rewound game: board, score and PRNG from the checkpoint.
    let counted = countedRng(seed, cp!.rngCalls);
    let rewound: GameState = { ...cp!.state, newTiles: [], mergedTiles: [] };

    // A fresh game replayed to the same move count.
    let freshCounted = countedRng(seed);
    let fresh: GameState = initGame(seed).state;
    for (const d of dirs) {
      if (fresh.moveCount >= target!) break;
      fresh = moveWithUndo(fresh, d, freshCounted).next;
    }
    expect(rewound.board).toEqual(fresh.board);
    expect(rewound.score).toBe(fresh.score);
    expect(rewound.moveCount).toBe(fresh.moveCount);
    expect(counted.calls()).toBe(freshCounted.calls());

    // Then both play the same next moves: identical boards, scores and spawn positions.
    const next: Direction[] = ["left", "down", "right", "up", "left", "up", "right", "down"];
    for (const d of next) {
      rewound = moveWithUndo(rewound, d, counted).next;
      fresh = moveWithUndo(fresh, d, freshCounted).next;
    }
    expect(rewound.board).toEqual(fresh.board);
    expect(rewound.score).toBe(fresh.score);
    expect(counted.calls()).toBe(freshCounted.calls());
  });

  it("the checkpoint is a copy: playing on does not change it", () => {
    const { cps } = playWithCheckpoints(30);
    const target = rewindTarget(30)!;
    const before = JSON.stringify(cps.get(target)!.state.board);
    let counted = countedRng(seed, cps.get(target)!.rngCalls);
    let s: GameState = { ...cps.get(target)!.state, newTiles: [], mergedTiles: [] };
    for (const d of ["left", "up", "down", "right"] as Direction[]) s = moveWithUndo(s, d, counted).next;
    expect(JSON.stringify(cps.get(target)!.state.board)).toBe(before);
  });
});

describe("Rewind wiring in App", () => {
  const app = readFileSync(join(__dirname, "../App.tsx"), "utf8");

  it("the charge runs first, and the board rewinds only after it is done", () => {
    expect(app).toMatch(/const \{ done, charged \} = await chargeRewind\(\{ alreadyCharged: pendingCharges, spend: spendUndoCredit \}\);\s*if \(!done\) \{ setRewindPending\(\{ seed, charged \}\); return; \}\s*setRewindPending\(null\);\s*if \(rewindTo\(target\)\) \{ setRewoundSeed\(seed\);/);
  });

  it("the offer is once per game, and the popup's primary action is the Rewind", () => {
    expect(app).toContain("const rewindUsed = !!seed && rewoundSeed === seed;");
    expect(app).toContain("onRewind={() => void handleRewind()}");
  });
});
