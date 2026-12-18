/** The value of a count-up `elapsed` ms into a run of `durationMs` to `target`. Eases out, lands exactly on target. */
export function countUpValue(elapsedMs: number, durationMs: number, target: number): number {
  const t = Math.min(1, Math.max(0, elapsedMs / durationMs));
  const eased = 1 - Math.pow(1 - t, 3);
  return t >= 1 ? target : Math.round(target * eased);
}

/** True when the player asked for less motion. Read at the time of use; false without a window. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
