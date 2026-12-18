// Scroll to a #hash target once the data above it has loaded, so a link to the profile's daily card lands on it.
import { useEffect, useRef } from "react";

/** How long to wait for the data before scrolling anyway, so the anchor still lands if the read never returns. */
export const ANCHOR_FALLBACK_MS = 6000;

export type AnchorPlan = "none" | "wait" | "scroll";

/** The decision: nothing to do without a matching hash; wait until the data is ready (or the fallback time passes); then scroll once. */
export function anchorScrollPlan(i: { hash: string; id: string; ready: boolean; elapsedMs: number; done: boolean }): AnchorPlan {
  if (i.done || i.hash !== `#${i.id}`) return "none";
  if (i.ready || i.elapsedMs >= ANCHOR_FALLBACK_MS) return "scroll";
  return "wait";
}

/** Scrolls the element with `id` into view (smoothly, or instantly under reduced motion) once `ready` is true. Runs once per mount. */
export function useScrollToAnchorWhenReady(id: string, ready: boolean) {
  const done = useRef(false);
  const started = useRef<number | null>(null);
  useEffect(() => {
    if (started.current === null) started.current = Date.now();
    const tick = () => {
      const plan = anchorScrollPlan({
        hash: window.location.hash, id, ready, elapsedMs: Date.now() - (started.current ?? Date.now()), done: done.current,
      });
      if (plan !== "scroll") return false;
      const el = document.getElementById(id);
      if (!el) return false;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      done.current = true;
      return true;
    };
    if (tick()) return;
    // Not ready yet: check again shortly (covers the fallback time even if `ready` never changes).
    const t = setInterval(() => { if (tick()) clearInterval(t); }, 250);
    return () => clearInterval(t);
  }, [id, ready]);
}
