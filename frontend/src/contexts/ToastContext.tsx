import { createContext, useContext, useState, useCallback, type ReactNode } from "react";
import { TOAST_DEFAULT_MS } from "../lib/toastQueue";

export type ToastType = "success" | "error" | "info" | "warning";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface Toast {
  id: string;
  type: ToastType;
  message: ReactNode;
  duration?: number;
  /** Buttons under the message (at most two). Using one dismisses the toast. */
  actions?: ToastAction[];
}

interface ToastContextValue {
  toasts: Toast[];
  /** Notifications are held back (a move is in progress). Queued toasts wait until this clears. */
  gated: boolean;
  setNotificationsGated: (gated: boolean) => void;
  showToast: (message: ReactNode, type: ToastType, duration?: number, actions?: ToastAction[]) => void;
  removeToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error("useToast must be used within ToastProvider");
  }
  return context;
}

/** Toasts queue here; ToastContainer shows one at a time and times it out (paused on hover and focus). */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [gated, setGated] = useState(false);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: ReactNode, type: ToastType, duration: number = TOAST_DEFAULT_MS, actions?: ToastAction[]) => {
      const id = Math.random().toString(36).substring(7);
      setToasts((prev) => [...prev, { id, message, type, duration, actions: actions?.slice(0, 2) }]);
    },
    []
  );

  return (
    <ToastContext.Provider value={{ toasts, gated, setNotificationsGated: setGated, showToast, removeToast }}>
      {children}
    </ToastContext.Provider>
  );
}
