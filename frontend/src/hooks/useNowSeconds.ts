import { useEffect, useState } from "react";

/**
 * Unix seconds, updated every second and again whenever the page becomes visible. A background tab's timers
 * are throttled, so the visibility update is what makes a returning player see the right time at once.
 */
export function useNowSeconds(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    const id = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}
