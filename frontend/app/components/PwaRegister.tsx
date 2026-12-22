"use client";

import { useEffect, useState } from "react";
import { watchForUpdate } from "../../src/lib/swUpdate";

/**
 * Registers the service worker. When a new build is waiting it announces that to UpdateNotice (a toast in the
 * notification queue), which offers the Reload action. This component renders nothing.
 */
export default function PwaRegister() {
  const [, setApply] = useState<(() => void) | null>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let cancelled = false;
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        if (cancelled) return;
        watchForUpdate(reg, !!navigator.serviceWorker.controller, (applyUpdate) => {
          setApply(() => applyUpdate);
          announceUpdate(applyUpdate);
        });
      })
      .catch(() => {
        // SW registration failing is non-fatal — the app still works fully online
      });
    return () => { cancelled = true; };
  }, []);

  return null;
}

export const UPDATE_READY_EVENT = "blockslide:update-ready";

/** Tell the notice (and any late listener) that a new build is waiting, with the function that applies it. */
export function announceUpdate(apply: () => void): void {
  (window as Window & { __blockslidePendingUpdate?: () => void }).__blockslidePendingUpdate = apply;
  window.dispatchEvent(new CustomEvent(UPDATE_READY_EVENT, { detail: apply }));
}
