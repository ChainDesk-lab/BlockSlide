/**
 * Session time left, from the chain's session start. Pure: the caller passes the clock, so a background tab
 * that comes back later gets the right answer at once, with no timer to catch up.
 */

/** Contract SESSION_TIMEOUT: a game must be submitted within this many seconds of its start. */
export const SESSION_LIMIT_SECS = 2 * 60 * 60;
/** The header shows the time left from here on. */
export const HEADER_SHOW_AFTER_SECS = 90 * 60;
/** The warning banner shows from here on, i.e. with 15 minutes left. */
export const WARN_AFTER_SECS = 105 * 60;

export type ExpiryView = {
  secondsLeft: number;
  showHeader: boolean;
  showBanner: boolean;
  expired: boolean;
};

export function expiryView(startSecs: number, nowSecs: number): ExpiryView {
  const elapsed = nowSecs - startSecs;
  const secondsLeft = Math.max(0, SESSION_LIMIT_SECS - elapsed);
  return {
    secondsLeft,
    showHeader: elapsed >= HEADER_SHOW_AFTER_SECS && secondsLeft > 0,
    showBanner: elapsed >= WARN_AFTER_SECS && secondsLeft > 0,
    expired: secondsLeft === 0,
  };
}

/**
 * The test-only session age from ?sessionAgeMin=, in seconds. Null unless the build allows it (the flag is
 * "1" on Preview and dev only), and null for anything that isn't a number of minutes from 0 to 240.
 */
export function testAgeOverrideSecs(search: string, allowed: string | undefined): number | null {
  if (allowed !== "1") return null;
  const raw = new URLSearchParams(search).get("sessionAgeMin");
  if (raw === null || raw.trim() === "") return null;
  const min = Number(raw);
  if (!Number.isFinite(min) || min < 0 || min > 240) return null;
  return Math.round(min * 60);
}

/** "mm:ss" for a countdown. */
export function formatLeft(secondsLeft: number): string {
  const m = Math.floor(secondsLeft / 60);
  const s = secondsLeft % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * The run as it is saved from the banner: ended, with the same score, tile and moves. A run already over is
 * returned unchanged, so a second tap can't alter it.
 */
export function endedForSave<T extends { over: boolean }>(state: T | null): T | null {
  if (!state) return null;
  return state.over ? state : { ...state, over: true };
}
