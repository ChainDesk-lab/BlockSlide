import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  Direction,
  GameState,
  generateSeed,
  initGame,
} from "../lib/gameLogic";
import { canUndoFrom, countedRng, moveWithUndo, undoTo, type CountedRng, type UndoSnapshot } from "../lib/undoHistory";

/** The board and PRNG position after `moveCount` moves, kept in memory for Rewind. */
interface Checkpoint { state: GameState; rngCalls: number }
import { getUserStorage, setUserStorage, removeUserStorage } from "../lib/unifiedStorage";
import { UNDO_ENABLED } from "../lib/constants";

const STORAGE_KEY = "game_state";

/** Drops the stored copy of this wallet's game without touching the board (used once a save is confirmed). */
export function forgetPersistedGame(address: string): void {
  removeUserStorage(address, STORAGE_KEY);
}

interface PersistedGame {
  seed: string;
  state: GameState;
  /** Undo credits used this game, still to be settled at submit. */
  undosUsed?: number;
  /** The wallet's on-chain best when this game started; null if it wasn't read. */
  bestAtStart?: number | null;
  /** Rewind checkpoints, by move count (see Checkpoint). Missing in saves from before Rewind. */
  checkpoints?: Array<[number, Checkpoint]>;
}

export function useGame(
  address?: string,
  inputEnabled: boolean = true,
  boardRef?: RefObject<HTMLElement | null>
) {
  const [state, setState] = useState<GameState | null>(null);
  const [seed, setSeed] = useState<string | null>(null);
  const [isInitialized, setIsInitialized] = useState(false);
  // Counted PRNG (lib/undoHistory.ts) so an undo can rewind it exactly.
  const rngRef = useRef<CountedRng | null>(null);
  // One checkpoint per move count (key = moveCount), in memory only. A restored run has none before the reload.
  const checkpointsRef = useRef<Map<number, Checkpoint>>(new Map());
  // Latest state, read synchronously by moves so the RNG is drawn once per
  // move (never inside a React state updater, which can run twice).
  const stateRef = useRef<GameState | null>(null);
  // State before the last move, for a one-step undo. Not persisted: a reload
  // clears it.
  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(null);
  // Mirror of undoSnapshot that updates synchronously, so two rapid Undo clicks (or overlapping
  // calls before React re-renders) can't both rewind and both count a credit.
  const undoSnapshotRef = useRef<UndoSnapshot | null>(null);
  const setSnapshot = useCallback((s: UndoSnapshot | null) => { undoSnapshotRef.current = s; setUndoSnapshot(s); }, []);
  // Undo credits used this game when they are settled at submit (UndoMode
  // "at_submit"). Persisted with the game so a reload can't reset it.
  const [undosUsed, setUndosUsed] = useState(0);
  // Direction of the most recent move — the animation layer needs it to know
  // which way tiles slid. Not part of GameState (that stays untouched).
  const [lastDirection, setLastDirection] = useState<Direction | null>(null);
  // True when the finished game on the board was restored from storage on load, not played in this visit.
  const [restoredRun, setRestoredRun] = useState(false);
  // The wallet's on-chain best when this game started, stored with the game. Null if it wasn't read.
  const [bestAtStart, setBestAtStart] = useState<number | null>(null);

  // Keep keyboard/touch handlers from firing while the player is on another
  // screen (Leaderboard/Shop). A ref avoids re-subscribing the listeners.
  const inputEnabledRef = useRef(inputEnabled);
  inputEnabledRef.current = inputEnabled;

  // Restore persisted game on mount
  useEffect(() => {
    if (!address) {
      setIsInitialized(true);
      return;
    }
    try {
      const raw = getUserStorage(address, STORAGE_KEY);
      if (!raw) {
        setIsInitialized(true);
        return;
      }
      const saved: PersistedGame = JSON.parse(raw);
      // Re-init RNG from seed and fast-forward to saved moveCount
      const rng = countedRng(saved.seed);
      // Replay moves is complex; instead we just restore the board state directly
      // and re-create the RNG at its current position by replaying dummy moves.
      // Simpler: store the RNG state indirectly by re-seeding and skipping.
      // For now, restore the board state and create a fresh RNG — tile spawning
      // will differ from the original sequence from this point, but the committed
      // seed still locks in the game's starting conditions.
      rngRef.current = rng;
      setSeed(saved.seed);
      const restored: GameState = {
        ...saved.state,
        newTiles:     [],
        mergedTiles:  [],
        // Guard fields added after old saves were written
        currentCombo: saved.state.currentCombo ?? 0,
        maxCombo:     saved.state.maxCombo     ?? 0,
      };
      stateRef.current = restored;
      // Checkpoints from before the reload keep the RNG position they were taken at, so a Rewind to one is exact.
      checkpointsRef.current = new Map(saved.checkpoints ?? []);
      setState(restored);
      setRestoredRun(!!(restored.over || restored.won));
      setBestAtStart(saved.bestAtStart ?? null);
      setSnapshot(null);
      setUndosUsed(saved.undosUsed ?? 0);
    } catch {
      // corrupt storage — ignore
    } finally {
      setIsInitialized(true);
    }
  }, [address]);

  // Persist game state whenever it changes
  useEffect(() => {
    if (!address || !state || !seed) return;
    const data: PersistedGame = { seed, state, undosUsed, bestAtStart, checkpoints: [...checkpointsRef.current.entries()] };
    setUserStorage(address, STORAGE_KEY, JSON.stringify(data));
  }, [address, state, seed, undosUsed, bestAtStart]);

  const startNewGame = useCallback((existingSeed?: string, bestOnChain: number | null = null) => {
    const s = existingSeed ?? generateSeed();
    console.log(`[useGame] startNewGame called with seed: ${s ? s.slice(0, 10) + "..." : "generated"}`);
    const { state: initial } = initGame(s);
    rngRef.current = countedRng(s);
    setSeed(s);
    stateRef.current = initial;
    checkpointsRef.current = new Map([[initial.moveCount, { state: initial, rngCalls: 0 }]]);
    setState(initial);
    setSnapshot(null);
    setUndosUsed(0);
    setLastDirection(null);
    setRestoredRun(false);
    setBestAtStart(bestOnChain);
    console.log(`[useGame] Game initialized with seed, phase should update to 'active' now`);
    return s;
  }, []);

  const clearGame = useCallback(() => {
    stateRef.current = null;
    checkpointsRef.current = new Map();
    setState(null);
    setSeed(null);
    setSnapshot(null);
    setUndosUsed(0);
    rngRef.current = null;
    setLastDirection(null);
    setRestoredRun(false);
    setBestAtStart(null);
    if (address) removeUserStorage(address, STORAGE_KEY);
  }, [address]);

  // Set while an Undo transaction is confirming: no move can land between the tap and the revert.
  const movesLockedRef = useRef(false);
  const setMovesLocked = useCallback((locked: boolean) => { movesLockedRef.current = locked; }, []);

  const handleMove = useCallback((dir: Direction) => {
    const counted = rngRef.current;
    const prev = stateRef.current;
    if (!counted || !prev || prev.over || prev.won || movesLockedRef.current) return;
    setLastDirection(dir);
    const { next, snapshot } = moveWithUndo(prev, dir, counted);
    stateRef.current = next;
    setState(next);
    if (snapshot) {
      setSnapshot(snapshot);
      checkpointsRef.current.set(next.moveCount, { state: next, rngCalls: counted.calls() });
    }
  }, []);

  /**
   * Take back the last move: board, score, combo and the PRNG position all go
   * back to just before it. One step only — after an undo, another move is
   * needed before undoing again. Returns false if there was nothing to undo.
   * Spending the on-chain credit is the caller's job (useGameSession). With
   * `countCredit`, the undo is added to this game's tally, settled at submit.
   */
  const undoLastMove = useCallback((options?: { countCredit?: boolean }): boolean => {
    if (!UNDO_ENABLED) return false; // operator switch off: the board is never rewound
    const snapshot = undoSnapshotRef.current;
    if (!seed || !snapshot || !canUndoFrom(stateRef.current, snapshot)) return false;
    undoSnapshotRef.current = null; // claimed now: a second call before re-render finds nothing
    const { state: restored, counted } = undoTo(seed, snapshot);
    // The move being taken back no longer has a checkpoint.
    if (stateRef.current) checkpointsRef.current.delete(stateRef.current.moveCount);
    rngRef.current = counted;
    stateRef.current = restored;
    setState(restored);
    setSnapshot(null);
    setLastDirection(null);
    if (options?.countCredit) setUndosUsed((n) => n + 1);
    return true;
  }, [seed, setSnapshot]);

  /**
   * Rewind: put the board, score and PRNG position back to the checkpoint after `target` moves.
   * Returns false when there is no checkpoint for that move count (for example, before a reload).
   */
  const rewindTo = useCallback((target: number): boolean => {
    const cp = checkpointsRef.current.get(target);
    if (!seed || !cp) return false;
    for (const k of [...checkpointsRef.current.keys()]) if (k > target) checkpointsRef.current.delete(k);
    rngRef.current = countedRng(seed, cp.rngCalls);
    const restored: GameState = { ...cp.state, newTiles: [], mergedTiles: [] };
    stateRef.current = restored;
    undoSnapshotRef.current = null;
    setState(restored);
    setSnapshot(null);
    setLastDirection(null);
    return true;
  }, [seed, setSnapshot]);

  const hasCheckpoint = useCallback((target: number): boolean => checkpointsRef.current.has(target), []);

  // Keyboard controls
  useEffect(() => {
    const KEYS: Record<string, Direction> = {
      ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
      w: "up", s: "down", a: "left", d: "right",
      k: "up", j: "down", h: "left", l: "right",
    };
    const onKey = (e: KeyboardEvent) => {
      if (!inputEnabledRef.current) return;
      const dir = KEYS[e.key];
      if (dir) {
        e.preventDefault();
        handleMove(dir);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleMove]);

  // Touch / swipe controls
  useEffect(() => {
    let startX = 0;
    let startY = 0;
    // Whether the finger came down on the board itself — only then do we
    // block the browser's native scroll/rubber-band, so the board stays
    // put during a swipe without stopping the user from scrolling the
    // rest of the page (controls, banners, etc.) elsewhere.
    let trackingBoard = false;

    const onTouchStart = (e: TouchEvent) => {
      if (!inputEnabledRef.current) {
        trackingBoard = false;
        return;
      }
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      trackingBoard = !!boardRef?.current?.contains(e.target as Node);
    };

    const onTouchMove = (e: TouchEvent) => {
      // Re-check inputEnabledRef here too (not just at touchstart) so a
      // screen change mid-gesture — leaving the game view — can never leave
      // scroll-blocking stuck on for whatever page the user lands on next.
      if (inputEnabledRef.current && trackingBoard) e.preventDefault();
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!inputEnabledRef.current) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      if (Math.max(absX, absY) < 20) return; // ignore taps

      if (absX > absY) {
        handleMove(dx > 0 ? "right" : "left");
      } else {
        handleMove(dy > 0 ? "down" : "up");
      }
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    // Must be non-passive so preventDefault() can actually stop the scroll.
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
    };
  }, [handleMove, boardRef]);

  const canUndo = canUndoFrom(state, undoSnapshot);

  /**
   * End the run now (the Save now action). Returns the ended state so the caller can submit it; the board
   * stays on screen with the game-over overlay.
   */
  const endGame = useCallback((): GameState | null => {
    const prev = stateRef.current;
    if (!prev) return null;
    const ended = prev.over ? prev : { ...prev, over: true };
    stateRef.current = ended;
    setState(ended);
    return ended;
  }, []);

  return { state, seed, startNewGame, clearGame, handleMove, isInitialized, lastDirection, canUndo, undoLastMove, setMovesLocked, rewindTo, hasCheckpoint, undosUsed, endGame, restoredRun, bestAtStart };
}
