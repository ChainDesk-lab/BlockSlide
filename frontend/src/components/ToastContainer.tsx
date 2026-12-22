"use client";

import { useEffect, useRef, useState } from "react";
import { useToast, type Toast } from "../contexts/ToastContext";
import { visibleToast } from "../lib/toastQueue";
import Notice from "./Notice";

/** One toast on screen. Times out after its duration; hover or focus pauses the clock; tap or the close button dismisses. */
function ToastSlot({ toast, onDone }: { toast: Toast; onDone: () => void }) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(toast.duration ?? 0);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    if (paused || remaining.current <= 0) return;
    const started = Date.now();
    const timer = setTimeout(() => doneRef.current(), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - started));
    };
  }, [paused, toast.id]);

  return (
    <div
      className="toast-slot"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      onClick={() => doneRef.current()}
    >
      <Notice
        tone={toast.type}
        className={`toast toast--${toast.type}`}
        role={toast.type === "error" || toast.type === "warning" ? "alert" : "status"}
        floating
        onDismiss={() => doneRef.current()}
        dismissLabel="Close"
        actions={toast.actions?.length ? toast.actions.map((a) => (
          <button
            key={a.label}
            type="button"
            className="btn btn--xs"
            onClick={(e) => { e.stopPropagation(); a.onClick(); doneRef.current(); }}
          >
            {a.label}
          </button>
        )) : undefined}
      >
        <p className="toast__message">{toast.message}</p>
      </Notice>
    </div>
  );
}

export default function ToastContainer() {
  const { toasts, gated, removeToast } = useToast();
  const current = visibleToast(toasts, gated);

  return (
    <div className="toast-container" aria-live="polite">
      {current && (
        <ToastSlot key={current.id} toast={current} onDone={() => removeToast(current.id)} />
      )}
    </div>
  );
}
