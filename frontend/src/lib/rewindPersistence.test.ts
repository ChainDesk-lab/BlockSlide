import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { initGame, type Direction, type GameState } from "./gameLogic";
import { countedRng, type CountedRng } from "./undoHistory";
import { rewindTarget } from "./rewind";
import {
  fromSavedRun,
  playMove,
  rewindRun,
  startCheckpoints,
  toSavedRun,
  type Checkpoints,
  type SavedRun,
} from "./runSession";
import { getUserStorage, setUserStorage } from "./unifiedStorage";
import { forgetPersistedGame } from "../hooks/useGame";

// Browser storage is replaced by an in-memory map, so the real save/restore/forget code runs here.
const store = vi.hoisted(() => new Map<string, string>());
vi.mock("./unifiedStorage", () => ({
  getUserStorage: (address: string | undefined, key: string) => store.get(`${address}:${key}`) ?? null,
  setUserStorage: (address: string | undefined, key: string, value: string) => {
    store.set(`${address}:${key}`, value);
  },
  removeUserStorage: (address: string | undefined, key: string) => {
    store.delete(`${address}:${key}`);
  },
}));

const SEED = "0x" + "3c".repeat(32);
const ATTEMPTS = 2000;
const DIRS: Direction[] = ["up", "down", "left", "right"];

/** Deterministic direction sequence (mulberry32), so every replay makes the same moves. */
function directions(seedNum: number): Direction[] {
  let a = seedNum;
  const out: Direction[] = [];
  for (let i = 0; i < ATTEMPTS; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    out.push(DIRS[Math.floor(r * 4)]);
  }
  return out;
}
const SEQ = directions(20260101);
const SEQ_AFTER = directions(99);

interface Run {
  seed: string;
  state: GameState;
  rng: CountedRng;
  cps: Checkpoints;
}

function newRun(): Run {
  const { state } = initGame(SEED);
  return { seed: SEED, state, rng: countedRng(SEED), cps: startCheckpoints(state) };
}

/** One attempted move, as the hook does it: ignored once the game is over. */
function step(run: Run, dir: Direction): void {
  if (run.state.over || run.state.won) return;
  run.state = playMove(run.state, dir, run.rng, run.cps).next;
}

/** Save the run to storage, then restore it, as a page reload does. */
function reloadAt(run: Run): Run {
  const json = JSON.stringify(
    toSavedRun({
      seed: run.seed,
      state: run.state,
      undosUsed: 0,
      bestAtStart: null,
      rngCalls: run.rng.calls(),
      checkpoints: run.cps,
    }),
  );
  const r = fromSavedRun(JSON.parse(json) as SavedRun);
  return { seed: r.seed, state: r.state, rng: r.rng, cps: r.checkpoints };
}

/** The game played to the end, with a reload after `reloadMoves` moves (or none). */
function finishedGame(reloadMoves: number | null): Run {
  let run = newRun();
  let k = 0;
  if (reloadMoves !== null) {
    while (run.state.moveCount < reloadMoves && k < ATTEMPTS) step(run, SEQ[k++]);
    run = reloadAt(run);
  }
  for (; k < ATTEMPTS; k++) step(run, SEQ[k]);
  return run;
}

/** What the player sees, plus the PRNG position. New-tile markers are not compared (Rewind clears them). */
function view(r: { state: GameState; rng: CountedRng }) {
  const { board, score, moveCount, over, won, highestTile, currentCombo, maxCombo } = r.state;
  return { board, score, moveCount, over, won, highestTile, currentCombo, maxCombo, draws: r.rng.calls() };
}

/** Rewind to `target`, then play on for 30 more moves. Returns the board right after Rewind and after the continuation. */
function rewindThenPlay(run: Run, target: number) {
  const back = rewindRun(run.seed, run.cps, target);
  if (!back) throw new Error(`no checkpoint at ${target}`);
  const cont: Run = { seed: run.seed, state: back.state, rng: back.rng, cps: run.cps };
  const rewound = view(cont);
  for (let i = 0; i < 30; i++) step(cont, SEQ_AFTER[i]);
  return { rewound, continued: view(cont) };
}

describe("a reload mid-game does not change the rest of the game", () => {
  it("the game after a reload matches the unbroken game move for move", () => {
    const ref = finishedGame(null);
    const reloaded = finishedGame(30);
    expect(ref.state.over).toBe(true); // the run went out of moves
    expect(ref.state.moveCount).toBeGreaterThan(60);
    expect(view(reloaded)).toEqual(view(ref));
  });

  it("the restored checkpoints are the same as the ones saved", () => {
    const before = newRun();
    let k = 0;
    while (before.state.moveCount < 30) step(before, SEQ[k++]);
    const after = reloadAt(before);
    expect([...after.cps.keys()]).toEqual([...before.cps.keys()]);
    for (const [move, cp] of before.cps) {
      expect(after.cps.get(move)?.rngCalls).toBe(cp.rngCalls);
      expect(after.cps.get(move)?.state.board).toEqual(cp.state.board);
    }
  });
});

describe("Rewind after a reload lands exactly where the unbroken game does", () => {
  const ref = finishedGame(null);
  const moves = ref.state.moveCount;
  const target = rewindTarget(moves)!;

  it("to a checkpoint taken after the reload (the Rewind the player is offered)", () => {
    expect(target).toBeGreaterThan(30); // a post-reload checkpoint
    const reloaded = finishedGame(30);
    expect(rewindThenPlay(reloaded, target)).toEqual(rewindThenPlay(finishedGame(null), target));
  });

  it("to a checkpoint taken before the reload", () => {
    const reloaded = finishedGame(30);
    expect(rewindThenPlay(reloaded, 10)).toEqual(rewindThenPlay(finishedGame(null), 10));
  });
});

describe("a confirmed save clears the stored run", () => {
  it("forgetPersistedGame removes the stored run and its checkpoints, so a reload has nothing to restore", () => {
    const address = "0x" + "aa".repeat(20);
    const run = finishedGame(30);
    setUserStorage(
      address,
      "game_state", // useGame's STORAGE_KEY
      JSON.stringify(toSavedRun({ seed: run.seed, state: run.state, undosUsed: 0, bestAtStart: null, rngCalls: run.rng.calls(), checkpoints: run.cps })),
    );
    expect(getUserStorage(address, "game_state")).not.toBeNull();
    forgetPersistedGame(address);
    expect(getUserStorage(address, "game_state")).toBeNull();
  });

  it("the submit path forgets the run only once the save is confirmed", () => {
    const app = readFileSync(join(__dirname, "../App.tsx"), "utf8");
    expect(app).toContain('if (phase === "done" && lastSubmit && address) forgetPersistedGame(address);');
  });
});
