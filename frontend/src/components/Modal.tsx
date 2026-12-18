// The shared dialog: WAI-ARIA dialog pattern. Rendered in place (server and client markup match), fixed over the page.
// While open, everything outside the dialog's ancestor path is inert. Focus moves in, is trapped, and returns on close.
// Escape and a tap on the backdrop close it unless `closable` is false (a transaction is in flight).
import { useEffect, useRef, type ReactNode } from "react";
import { nextFocusIndex } from "../lib/modalControl";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
}

export interface ModalProps {
  open: boolean;
  /** id of the element that names the dialog (aria-labelledby). */
  titleId: string;
  /** False while the player must not lose work: Escape, backdrop and the caller's close control are disabled. */
  closable?: boolean;
  onRequestClose: () => void;
  /** CSS selector for where focus goes after close (e.g. the pill that replaces it). Falls back to the opener. */
  returnFocusSelector?: string;
  className?: string;
  children: ReactNode;
}

export default function Modal(p: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Latest props for the document listeners, without re-binding them on every render.
  const latest = useRef(p);
  latest.current = p;

  // On open: inert the rest of the page, move focus in. On close: restore both.
  useEffect(() => {
    if (!p.open) return;
    const dlg = dialogRef.current;
    if (!dlg) return;
    const opener = document.activeElement as HTMLElement | null;

    // Inert every sibling along the path from the dialog up to <body>, so only the dialog is interactive.
    const inerted: HTMLElement[] = [];
    let node: HTMLElement = dlg;
    while (node.parentElement && node.parentElement !== document.documentElement) {
      for (const sib of Array.from(node.parentElement.children)) {
        if (sib !== node && sib instanceof HTMLElement && !sib.inert) {
          sib.inert = true;
          inerted.push(sib);
        }
      }
      node = node.parentElement;
    }

    // Initial focus: the element marked data-autofocus (the primary action), else the first control, else the dialog.
    const target = dlg.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(dlg)[0] ?? dlg;
    target.focus();

    return () => {
      inerted.forEach((el) => { el.inert = false; });
      const back = latest.current.returnFocusSelector ? document.querySelector<HTMLElement>(latest.current.returnFocusSelector) : null;
      // After the pill (or whatever replaces the dialog) is in the DOM.
      requestAnimationFrame(() => {
        const dest = back ?? opener;
        if (dest && dest.isConnected) dest.focus();
      });
    };
  }, [p.open]);

  // Escape closes; Tab stays inside the dialog.
  useEffect(() => {
    if (!p.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (latest.current.closable !== false) latest.current.onRequestClose();
        return;
      }
      if (e.key !== "Tab") return;
      const dlg = dialogRef.current;
      if (!dlg) return;
      const items = focusables(dlg);
      e.preventDefault();
      if (items.length === 0) { dlg.focus(); return; }
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && dlg.contains(active);
      const idx = inside ? items.indexOf(active!) : -1;
      items[nextFocusIndex(idx, items.length, e.shiftKey)].focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [p.open]);

  if (!p.open) return null;
  return (
    <div
      className="modal-overlay"
      onPointerDown={(e) => {
        // A tap on the dimmed backdrop (not on the dialog) closes it, unless closing is locked.
        if (e.target === e.currentTarget && latest.current.closable !== false) latest.current.onRequestClose();
      }}
    >
      <div ref={dialogRef} className={`modal ${p.className ?? ""}`} role="dialog" aria-modal="true" aria-labelledby={p.titleId} tabIndex={-1}>
        {p.children}
      </div>
    </div>
  );
}
