import { useEffect, useState } from "react";
import { countUpValue, prefersReducedMotion } from "../lib/countUp";

/**
 * Counts from 0 up to `target` over `durationMs` while `enabled`. Off, or with reduced motion, it shows the
 * target at once. Restarts whenever the target or the enabled flag changes.
 */
export function useCountUp(target: number, durationMs: number, enabled: boolean): number {
  const [value, setValue] = useState(target);
  useEffect(() => {
    if (!enabled || prefersReducedMotion()) {
      setValue(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    setValue(0);
    const frame = (now: number) => {
      setValue(countUpValue(now - start, durationMs, target));
      if (now - start < durationMs) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs, enabled]);
  return enabled && !prefersReducedMotion() ? value : target;
}
