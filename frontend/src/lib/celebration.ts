// Game-over sheet and the celebration after a confirmed submit: stage, tier, copy and no-repeat memory.
// Pure logic plus small localStorage helpers. The submit hook is not touched; this only reads its phase and error.
import type { PipMood } from "./gameFeel";

/** Where the game-over flow is. Null means no finished game. */
export type SubmitStage = "ready" | "confirm-wallet" | "saving" | "rejected" | "error" | "done";

export function submitStage(i: {
  gameEnded: boolean;
  phase: string;
  error: string | null;
  /** Email (Magic) account: no wallet signature step. */
  isEmail: boolean;
}): SubmitStage | null {
  if (!i.gameEnded) return null;
  if (i.phase === "done") return "done";
  if (i.phase === "finalizing") return "saving";
  if (i.phase === "submitting") return i.isEmail ? "saving" : "confirm-wallet";
  if (i.error) return /reject|denied|cancel/i.test(i.error) ? "rejected" : "error";
  return "ready";
}

/** Pip's mood for each stage. The ready stage is "cheer" (happy), or "wow" for a new best; see the sheet. */
export const STAGE_MOOD: Record<SubmitStage, PipMood> = {
  ready: "cheer",
  "confirm-wallet": "focus",
  saving: "focus",
  rejected: "soft",
  error: "soft",
  done: "cheer",
};

export type Tier = "best" | "better" | "lower";

/** best: above the on-chain best before this game. better: above your last submitted game. lower: otherwise. */
export function tierFor(score: number, bestBefore: number, lastSubmitted: number | null): Tier {
  if (score > 0 && score > bestBefore) return "best";
  if (lastSubmitted !== null && score > lastSubmitted) return "better";
  return "lower";
}

export interface Line {
  mood: PipMood;
  text: string;
  icon: "flame" | "trophy" | "sparkle" | "target";
}

/**
 * Celebration copy: templates, filled with the submitted run. Placeholders: {score}, {tile} (best tile),
 * {moves} (moves in the run), {delta} (points above the last submitted run). Lines celebrate effort, not only
 * the result. No emojis. Ten per tier, so the no-repeat memory (RECENT_LIMIT) always has fresh lines to pick.
 */
export const TIER_LINES: Record<Tier, Line[]> = {
  best: [
    { mood: "wow", icon: "flame", text: "New best! {tile} tile in {moves} moves. That's focus!" },
    { mood: "wow", icon: "trophy", text: "Record smashed at {score} points. Look at you go!" },
    { mood: "wow", icon: "flame", text: "A new personal best. {moves} moves of careful sliding" },
    { mood: "wow", icon: "trophy", text: "Top of your game. {score} points on the board" },
    { mood: "wow", icon: "flame", text: "New record! Your best just got better" },
    { mood: "wow", icon: "trophy", text: "Personal best, and it shows. Keep going" },
    { mood: "wow", icon: "flame", text: "That's your best run yet. {tile} tile, {moves} moves" },
    { mood: "wow", icon: "trophy", text: "Best score so far. Pip is impressed" },
    { mood: "wow", icon: "flame", text: "{tile} tile in {moves} moves. That's your best, and it earned it" },
    { mood: "wow", icon: "trophy", text: "New best on the board. Patience paid off" },
  ],
  better: [
    { mood: "cheer", icon: "sparkle", text: "You beat your last run by {delta}. Keep climbing!" },
    { mood: "cheer", icon: "sparkle", text: "Up {delta} on your last game. Amazing!" },
    { mood: "cheer", icon: "sparkle", text: "Better than last time. You're smashing it!" },
    { mood: "cheer", icon: "sparkle", text: "Your score climbed by {delta}. Nice work" },
    { mood: "cheer", icon: "sparkle", text: "Stronger than your last run, over {moves} moves" },
    { mood: "cheer", icon: "sparkle", text: "Beat your last game. Keep the momentum going" },
    { mood: "cheer", icon: "sparkle", text: "{score} points, up from last time. Good momentum" },
    { mood: "cheer", icon: "sparkle", text: "Another step up. You're getting there" },
    { mood: "cheer", icon: "sparkle", text: "That {tile} tile shows real progress" },
    { mood: "cheer", icon: "sparkle", text: "That run was better. Carry it forward" },
  ],
  lower: [
    { mood: "soft", icon: "target", text: "Good run! {moves} moves of practice. Go again while it's fresh" },
    { mood: "soft", icon: "target", text: "Every game counts toward your reward" },
    { mood: "soft", icon: "target", text: "Not your best, but every run teaches you" },
    { mood: "soft", icon: "target", text: "Take a breath and try another board" },
    { mood: "soft", icon: "target", text: "Good effort. The next one could be the one" },
    { mood: "soft", icon: "target", text: "Solid run. Your {tile} tile shows the skill" },
    { mood: "soft", icon: "target", text: "Small step back, big comeback ahead" },
    { mood: "soft", icon: "target", text: "Keep sliding. Your best is still in you" },
    { mood: "soft", icon: "target", text: "You stuck with {moves} moves. That's effort" },
    { mood: "soft", icon: "target", text: "Shake it off. The next board is a fresh start" },
  ],
};

/** Lines for the all-rewards-earned state. They never mention earning. */
export const ALL_DONE_LINES: Line[] = [
  { mood: "cheer", icon: "sparkle", text: "Great session today" },
  { mood: "cheer", icon: "sparkle", text: "Your streak is safe" },
  { mood: "cheer", icon: "sparkle", text: "Well played today. Pip is proud" },
  { mood: "cheer", icon: "sparkle", text: "Good day on the board" },
  { mood: "cheer", icon: "sparkle", text: "A full day on the board. Nice work" },
  { mood: "cheer", icon: "sparkle", text: "You kept the streak alive today" },
  { mood: "cheer", icon: "sparkle", text: "Strong day. Rest up for tomorrow" },
  { mood: "cheer", icon: "sparkle", text: "Your board thanks you. See you tomorrow" },
];

/** The celebration line for a confirmed submit: the all-done pool when every reward is earned today, else the tier pool. */
export function celebrationLine(i: { tier: Tier; allDone: boolean; recent: string[]; seed: number }): Line {
  const pool = i.allDone ? ALL_DONE_LINES : TIER_LINES[i.tier];
  const text = pickFresh(pool.map((l) => l.text), i.recent, i.seed);
  return pool.find((l) => l.text === text) ?? pool[0];
}

export interface LineContext {
  score: number;
  tile: number;
  moves: number;
  /** Points above the last submitted run (0 when there was none). */
  delta: number;
}

const fmt = (n: number) => Math.max(0, Math.round(n)).toLocaleString("en-US");

/** A line template with its placeholders filled in. Unknown placeholders are left as they are. */
export function renderLine(text: string, ctx: LineContext): string {
  const values: Record<string, string> = { score: fmt(ctx.score), tile: fmt(ctx.tile), moves: fmt(ctx.moves), delta: fmt(ctx.delta) };
  return text.replace(/\{(score|tile|moves|delta)\}/g, (_, key: string) => values[key]);
}

/** How many lines a player must not see again in a row. */
export const RECENT_LIMIT = 5;

/**
 * Picks a line that isn't one of the recent ones. `seed` varies the choice between games.
 * If every candidate is recent (not possible with the pools here), it falls back to the whole pool.
 */
export function pickFresh(pool: string[], recent: string[], seed: number): string {
  const fresh = pool.filter((t) => !recent.includes(t));
  const candidates = fresh.length > 0 ? fresh : pool;
  return candidates[Math.abs(Math.floor(seed)) % candidates.length];
}

export type ProgressKind = "earned" | "more" | "one" | "under" | "unverified" | "all" | "unknown";

export interface ProgressInput {
  verified: boolean;
  score: number;
  minScore: number;
  rewardG: number;
  rewardsPerPlayer: number;
  rewardsLeft: number;
  /** Qualifying games today, including this one once it is submitted. */
  gamesToday: number;
  gamesPerReward: number;
  /** The reward this submit earned (G$, V8: claimed later on the profile), or null. */
  earnedG: number | null;
  /** The daily reward contract is on and the chain read is available. */
  known: boolean;
}

export interface ProgressCopy {
  kind: ProgressKind;
  icon: "coin" | "moon" | "shield" | "target";
  /** Main line. */
  text: string;
  /** Smaller line under it (e.g. the next reward). */
  sub: string | null;
  /** Segments filled out of gamesPerReward. */
  filled: number;
  total: number;
}

export function progressCopy(i: ProgressInput, seed: number, recent: string[]): ProgressCopy {
  const gpr = Math.max(1, i.gamesPerReward);
  const rg = i.rewardG;
  const cycle = i.gamesToday % gpr;
  const earnedFull = i.earnedG !== null;
  const filled = earnedFull && cycle === 0 ? gpr : cycle;
  const base = { filled, total: gpr };

  if (!i.known) return { ...base, kind: "unknown", icon: "target", text: "Saved. Keep going for your reward", sub: null };
  if (i.earnedG !== null) {
    return { ...base, kind: "earned", icon: "coin", text: `Reward unlocked! ${i.earnedG} G$ is ready to claim`, sub: null };
  }
  if (!i.verified) return { ...base, kind: "unverified", icon: "shield", text: `Verify to start earning ${rg} G$ rewards`, sub: null };
  if (i.score < i.minScore) return { ...base, kind: "under", icon: "target", text: `Score ${i.minScore}+ to count toward your ${rg} G$`, sub: null };
  if (i.rewardsLeft <= 0) return { ...base, kind: "all", icon: "moon", text: `All ${i.rewardsPerPlayer} rewards earned today. See you tomorrow!`, sub: null };

  const left = (gpr - cycle) % gpr;
  if (left === 0) return { ...base, kind: "unknown", icon: "target", text: "Saved. Keep going for your reward", sub: null };
  if (left === 1) {
    const pool = [`Just 1 more game for ${rg} G$!`, `1 more game and the ${rg} G$ is yours!`];
    return { ...base, kind: "one", icon: "coin", text: pickFresh(pool, recent, seed), sub: null };
  }
  const pool = [
    `${left} more games to your ${rg} G$`,
    `${left} more games and ${rg} G$ is yours`,
    `${left} games left until ${rg} G$`,
  ];
  return { ...base, kind: "more", icon: "coin", text: pickFresh(pool, recent, seed), sub: null };
}

// ── Device memory (localStorage) ───────────────────────────────────────────────

export const RECENT_STORAGE_KEY = "blockslide:celebration:recent:v1";
export const LAST_SUBMITTED_KEY = "blockslide:celebration:last-submitted:v1";

export function readRecent(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const v = JSON.parse(window.localStorage.getItem(RECENT_STORAGE_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(-RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

/** Remembers lines shown, keeping the last RECENT_LIMIT. */
export function rememberLines(lines: string[]): void {
  if (typeof window === "undefined") return;
  try {
    const next = [...readRecent(), ...lines].slice(-RECENT_LIMIT);
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: lines may repeat, which is harmless.
  }
}

export function readLastSubmitted(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LAST_SUBMITTED_KEY);
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

export function writeLastSubmitted(score: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAST_SUBMITTED_KEY, String(score));
  } catch {
    // Storage blocked: the next game compares with nothing.
  }
}
