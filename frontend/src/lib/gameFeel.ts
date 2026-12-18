// Game feel v2: results card, Pip mascot moods and the journey map.
// Pure logic only (no React). Submit logic lives elsewhere and is not touched here.

/** Feature flag. On by default; set NEXT_PUBLIC_GAME_FEEL_V2=false in Vercel to switch it off. */
export function isGameFeelV2(flag: string | undefined): boolean {
  if (flag === undefined) return true;
  return !["0", "false", "off", "no"].includes(flag.trim().toLowerCase());
}

export type PipMood = "wow" | "focus" | "cheer" | "soft";

/** Pip SVG per mood (files live in public/pip). */
export const PIP_SRC: Record<PipMood, string> = {
  wow: "/pip/pip-wow.svg",
  focus: "/pip/pip-focus.svg",
  cheer: "/pip/pip-happy.svg",
  soft: "/pip/pip-soft.svg",
};

/** Results mood: a big merge or 2048 is "wow", a new personal best is "cheer", otherwise a "one more?" nudge. */
export function pickResultMood(r: { won: boolean; highestTile: number; newBest: boolean }): PipMood {
  if (r.won || r.highestTile >= 1024) return "wow";
  if (r.newBest) return "cheer";
  return "soft";
}

export interface GameFeelProgress {
  /** Finished games on this device. */
  games: number;
  bestScore: number;
  bestTile: number;
  /** Identifies the last finished game recorded, so a reload doesn't count it twice. */
  lastKey: string | null;
}

export const EMPTY_PROGRESS: GameFeelProgress = { games: 0, bestScore: 0, bestTile: 0, lastKey: null };
export const PROGRESS_STORAGE_KEY = "blockslide:game-feel:progress:v1";

export function parseProgress(raw: string | null | undefined): GameFeelProgress {
  if (!raw) return EMPTY_PROGRESS;
  try {
    const v = JSON.parse(raw) as Partial<GameFeelProgress>;
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0);
    return {
      games: Math.floor(num(v.games)),
      bestScore: num(v.bestScore),
      bestTile: num(v.bestTile),
      lastKey: typeof v.lastKey === "string" ? v.lastKey : null,
    };
  } catch {
    return EMPTY_PROGRESS;
  }
}

export interface RecordedGame {
  progress: GameFeelProgress;
  /** A new best score, counted only from the second game on. */
  newBest: boolean;
  /** Progress before this game, for "above your old best". */
  prevBestScore: number;
  /** False when this game was already recorded (same key). */
  recorded: boolean;
}

export function gameKey(g: { score: number; moveCount: number; highestTile: number }): string {
  return `${g.score}:${g.moveCount}:${g.highestTile}`;
}

export function recordGame(
  prev: GameFeelProgress,
  g: { score: number; highestTile: number; moveCount: number },
): RecordedGame {
  const key = gameKey(g);
  if (prev.lastKey === key) {
    return { progress: prev, newBest: false, prevBestScore: prev.bestScore, recorded: false };
  }
  const newBest = prev.games > 0 && g.score > prev.bestScore;
  const progress: GameFeelProgress = {
    games: prev.games + 1,
    bestScore: Math.max(prev.bestScore, g.score),
    bestTile: Math.max(prev.bestTile, g.highestTile),
    lastKey: key,
  };
  return { progress, newBest, prevBestScore: prev.bestScore, recorded: true };
}

export interface JourneyStop {
  id: string;
  label: string;
  done: boolean;
}

/** Stops on the journey map, in order. Progress is this device's own record. */
export function journeyStops(p: GameFeelProgress): JourneyStop[] {
  const tile = (n: number): JourneyStop => ({ id: `tile-${n}`, label: `Reach ${n.toLocaleString("en-US")}`, done: p.bestTile >= n });
  return [
    { id: "first-game", label: "First game", done: p.games >= 1 },
    tile(128),
    { id: "score-2000", label: "Score 2,000", done: p.bestScore >= 2000 },
    tile(256),
    tile(512),
    tile(1024),
    tile(2048),
  ];
}

export function nextStop(stops: JourneyStop[]): JourneyStop | null {
  return stops.find((s) => !s.done) ?? null;
}

/** Reads the stored progress. Returns EMPTY_PROGRESS when storage is unavailable. */
export function readProgress(): GameFeelProgress {
  if (typeof window === "undefined") return EMPTY_PROGRESS;
  try {
    return parseProgress(window.localStorage.getItem(PROGRESS_STORAGE_KEY));
  } catch {
    return EMPTY_PROGRESS;
  }
}

export function writeProgress(p: GameFeelProgress): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(p));
  } catch {
    // Storage full or blocked: the results card still shows this game, progress just isn't kept.
  }
}
