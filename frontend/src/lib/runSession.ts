/**
 * The in-memory run behind the board: moves, Rewind checkpoints and the saved form.
 * Pure (no React, no storage) so the reload and Rewind behaviour can be tested directly.
 * useGame calls these functions and keeps the results in its refs.
 */
import type { Direction, GameState } from "./gameLogic";
import { countedRng, moveWithUndo, type CountedRng, type UndoSnapshot } from "./undoHistory";

/** The board and PRNG position after `moveCount` moves. */
export interface Checkpoint { state: GameState; rngCalls: number }

/** Checkpoints keyed by move count. */
export type Checkpoints = Map<number, Checkpoint>;

/** The run as stored in localStorage. Older saves may lack `rngCalls` and `checkpoints`. */
export interface SavedRun {
  seed: string;
  state: GameState;
  undosUsed?: number;
  bestAtStart?: number | null;
  /** PRNG draws taken so far, so a reload continues the same tile sequence. */
  rngCalls?: number;
  checkpoints?: Array<[number, Checkpoint]>;
}

/** Checkpoints for a fresh game: just the opening board. */
export function startCheckpoints(initial: GameState): Checkpoints {
  return new Map([[initial.moveCount, { state: initial, rngCalls: 0 }]]);
}

/**
 * One move. When the board changed, a checkpoint is recorded for the new move count.
 * Returns the undo snapshot, or null when nothing moved.
 */
export function playMove(
  prev: GameState,
  dir: Direction,
  counted: CountedRng,
  checkpoints: Checkpoints,
): { next: GameState; snapshot: UndoSnapshot | null } {
  const result = moveWithUndo(prev, dir, counted);
  if (result.snapshot) checkpoints.set(result.next.moveCount, { state: result.next, rngCalls: counted.calls() });
  return result;
}

/**
 * Rewind: the board, score and PRNG position after `target` moves. Later checkpoints are dropped.
 * Returns null when there is no checkpoint for `target`.
 */
export function rewindRun(
  seed: string,
  checkpoints: Checkpoints,
  target: number,
): { state: GameState; rng: CountedRng } | null {
  const cp = checkpoints.get(target);
  if (!cp) return null;
  for (const k of [...checkpoints.keys()]) if (k > target) checkpoints.delete(k);
  return {
    state: { ...cp.state, newTiles: [], mergedTiles: [] },
    rng: countedRng(seed, cp.rngCalls),
  };
}

/** The saved form of a run. */
export function toSavedRun(run: {
  seed: string;
  state: GameState;
  undosUsed: number;
  bestAtStart: number | null;
  rngCalls: number;
  checkpoints: Checkpoints;
}): SavedRun {
  return {
    seed: run.seed,
    state: run.state,
    undosUsed: run.undosUsed,
    bestAtStart: run.bestAtStart,
    rngCalls: run.rngCalls,
    checkpoints: [...run.checkpoints.entries()],
  };
}

/**
 * Restore a saved run. The PRNG is put back at its saved draw count, so later moves draw the
 * same tiles as the game would have without the reload. Checkpoints keep their draw counts.
 */
export function fromSavedRun(saved: SavedRun): {
  seed: string;
  state: GameState;
  rng: CountedRng;
  checkpoints: Checkpoints;
  undosUsed: number;
  bestAtStart: number | null;
} {
  return {
    seed: saved.seed,
    state: {
      ...saved.state,
      newTiles: [],
      mergedTiles: [],
      // Guard fields added after old saves were written.
      currentCombo: saved.state.currentCombo ?? 0,
      maxCombo: saved.state.maxCombo ?? 0,
    },
    rng: countedRng(saved.seed, saved.rngCalls ?? 0),
    checkpoints: new Map(saved.checkpoints ?? []),
    undosUsed: saved.undosUsed ?? 0,
    bestAtStart: saved.bestAtStart ?? null,
  };
}
