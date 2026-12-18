"use client";
// Preview/dev-only panel: shows the submit stage transitions and which success route fired.
// Shown only when the build allows it AND the URL has ?submitDebug=1.
import { useEffect, useState, useSyncExternalStore } from "react";
import { submitDebugEnabled, subscribeSubmitLog, submitLogSnapshot } from "../lib/submitLog";

export default function SubmitDebugPanel() {
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    setWanted(submitDebugEnabled() && new URLSearchParams(window.location.search).get("submitDebug") === "1");
  }, []);
  const entries = useSyncExternalStore(subscribeSubmitLog, submitLogSnapshot, () => []);
  if (!wanted) return null;
  return (
    <div data-testid="submit-debug" role="log" aria-label="Submit debug log"
      style={{ position: "fixed", left: 8, right: 8, bottom: 8, maxHeight: "40vh", overflow: "auto", zIndex: 9999, pointerEvents: "none",
        background: "rgba(20,20,20,0.92)", color: "#e8e8e8", font: "11px/1.4 ui-monospace, monospace", padding: 8, borderRadius: 8 }}>
      <strong>Submit debug (Preview only)</strong>
      {entries.length === 0 && <div>No submit events yet.</div>}
      {entries.map((e, i) => (
        <div key={i} data-source={e.source}>
          {new Date(e.t).toISOString().slice(11, 23)} [{e.source}] {e.event}
        </div>
      ))}
    </div>
  );
}
