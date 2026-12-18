"use client";

import { useEffect, useState } from "react";
import { watchForUpdate } from "../../src/lib/swUpdate";

/** Registers the service worker and offers "New version available" when a new build is waiting. */
export default function PwaRegister() {
  const [apply, setApply] = useState<(() => void) | null>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let cancelled = false;
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        if (cancelled) return;
        watchForUpdate(reg, !!navigator.serviceWorker.controller, (applyUpdate) => setApply(() => applyUpdate));
      })
      .catch(() => {
        // SW registration failing is non-fatal — the app still works fully online
      });
    return () => { cancelled = true; };
  }, []);

  if (!apply) return null;
  return (
    <div className="update-prompt" role="status">
      <span>New version available</span>
      <button type="button" className="update-prompt__reload" onClick={apply}>Reload</button>
    </div>
  );
}
