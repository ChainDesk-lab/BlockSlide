import { useEffect, useRef, useState } from "react";
import Pip from "./Pip";
import type { PipMessage } from "../lib/pipMessages";

export interface PipPop extends PipMessage {
  /** Changes for every new popup, so the same text can show again after a new game. */
  id: number;
}

interface PipPopupProps {
  pop: PipPop | null;
  /** Auto-hide after this many ms. */
  autoHideMs?: number;
}

/**
 * Pip's speech bubble after a finished game. It enters from the top edge, below the header, and
 * never covers the Submit card: if the bubble would overlap that card it stays hidden. Tap to dismiss.
 */
export default function PipPopup({ pop, autoHideMs = 6000 }: PipPopupProps) {
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!pop) { setOpen(false); return; }
    setOpen(true);
    const t = setTimeout(() => setOpen(false), autoHideMs);
    return () => clearTimeout(t);
  }, [pop, autoHideMs]);

  // Hide while the bubble would sit on the Submit card. Checked on open, scroll and resize.
  useEffect(() => {
    if (!open) return;
    const check = () => {
      const box = boxRef.current?.getBoundingClientRect();
      const submit = document.querySelector(".submit-card")?.getBoundingClientRect();
      if (!box || !submit || submit.height === 0) { setBlocked(false); return; }
      const overlaps = box.bottom > submit.top && box.top < submit.bottom && box.right > submit.left && box.left < submit.right;
      setBlocked(overlaps);
    };
    check();
    window.addEventListener("scroll", check, { passive: true });
    window.addEventListener("resize", check);
    return () => {
      window.removeEventListener("scroll", check);
      window.removeEventListener("resize", check);
    };
  }, [open, pop]);

  if (!pop) return null;
  const hidden = !open || blocked;
  return (
    <div
      ref={boxRef}
      className={`pip-pop ${hidden ? "pip-pop--hidden" : ""}`}
      role="status"
      aria-live="polite"
      aria-hidden={hidden}
      onClick={() => setOpen(false)}
      data-testid="pip-popup"
    >
      <Pip mood={pop.mood} size={56} className="pip-pop__pip" />
      <div className="pip-pop__bubble">{pop.text}</div>
    </div>
  );
}
