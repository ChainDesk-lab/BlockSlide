"use client";

import { useEffect } from "react";
import { useToast } from "../contexts/ToastContext";

/** "New version available": a notification-queue toast with a Reload action. Listens for the service-worker announcement. */
export default function UpdateNotice() {
  const { showToast } = useToast();

  useEffect(() => {
    const show = (apply: () => void) => {
      showToast("New version available", "info", undefined, [{ label: "Reload", onClick: apply }]);
    };
    const onReady = (e: Event) => show((e as CustomEvent<() => void>).detail);
    window.addEventListener("blockslide:update-ready", onReady);
    // A build that was ready before this component mounted.
    const pending = (window as Window & { __blockslidePendingUpdate?: () => void }).__blockslidePendingUpdate;
    if (pending) show(pending);
    return () => window.removeEventListener("blockslide:update-ready", onReady);
  }, [showToast]);

  return null;
}
