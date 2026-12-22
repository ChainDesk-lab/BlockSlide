"use client";

import { useState, type ReactNode } from "react";
import { CheckCircleIcon, CoinIcon, CopyIcon, ErrorIcon, InfoIcon, WarningIcon } from "../../../src/components/icons";

/** Shared pieces for the admin screens. Same tokens, fonts and icons as the rest of the app. */
export const CELOSCAN = "https://celoscan.io";
export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const formatG = (n: number) => n.toLocaleString("en-US");

/** A section card: title and one line of description on the left, actions grouped on the right. */
export function Section({ id, title, description, actions, children }: {
  id: string;
  title: string;
  description?: string;
  /** Buttons for the section, in order: the primary one first (filled), the others outlined. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="card adm-section" aria-labelledby={`${id}-title`}>
      <header className="adm-section__head">
        <div className="adm-section__heading">
          <h2 id={`${id}-title`} className="adm-section__title">{title}</h2>
          {description && <p className="adm-section__desc">{description}</p>}
        </div>
        {actions && <div className="adm-section__actions">{actions}</div>}
      </header>
      <div className="adm-section__body">{children}</div>
    </section>
  );
}

export function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="card adm-stat">
      <p className="adm-stat__label">{label}</p>
      <p className="adm-stat__value">{value}</p>
      {sub && <p className="adm-stat__sub">{sub}</p>}
    </div>
  );
}

export type PillTone = "pending" | "paid" | "approved" | "rejected" | "warn" | "neutral";
const PILL_ICON: Partial<Record<PillTone, ReactNode>> = {
  paid: <CheckCircleIcon size={13} />,
  approved: <CheckCircleIcon size={13} />,
  rejected: <ErrorIcon size={13} />,
  warn: <WarningIcon size={13} />,
  pending: <InfoIcon size={13} />,
};

/** A status pill. Carries an icon and a word, so the state never depends on colour alone. */
export function Pill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return <span className={`adm-pill adm-pill--${tone}`}>{PILL_ICON[tone]}{children}</span>;
}

/** Copies text, and says so for a moment. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked */ }
  };
  return (
    <button type="button" className="adm-copy" onClick={copy} aria-label={`${label} ${text}`}>
      <CopyIcon size={13} />{copied ? "Copied" : label}
    </button>
  );
}

/** A shortened address with its full value on hover, a copy button, and a Celoscan link. */
export function AddressChip({ address }: { address: string }) {
  return (
    <span className="adm-addr">
      <code title={address}>{shortAddr(address)}</code>
      <CopyButton text={address} />
      <a href={`${CELOSCAN}/address/${address}`} target="_blank" rel="noopener noreferrer" aria-label={`${shortAddr(address)} on Celoscan`}>Celoscan ↗</a>
    </span>
  );
}

/** A transaction hash, linked to Celoscan. */
export function TxLink({ hash }: { hash: string }) {
  return <a className="adm-tx" href={`${CELOSCAN}/tx/${hash}`} target="_blank" rel="noopener noreferrer" title={hash}>{shortAddr(hash)} ↗</a>;
}

/** A number in G$, right-aligned, with thousands separators. */
export function Money({ value }: { value: number }) {
  return <span className="adm-money">{formatG(value)} <span className="adm-money__unit">G$</span></span>;
}

/** An empty list: an icon and a short message, centred in the card. */
export function EmptyState({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="adm-empty" role="status">
      <span className="adm-empty__icon" aria-hidden="true">{icon ?? <CoinIcon size={22} />}</span>
      <p>{children}</p>
    </div>
  );
}

/** An amber notice (not checked, needs attention) or a red one (an error). */
export function Alert({ tone, children }: { tone: "warn" | "error" | "ok"; children: ReactNode }) {
  const icon = tone === "warn" ? <WarningIcon size={16} /> : tone === "error" ? <ErrorIcon size={16} /> : <CheckCircleIcon size={16} />;
  return (
    <div className={`adm-alert adm-alert--${tone}`} role={tone === "error" ? "alert" : "status"}>
      <span className="adm-alert__icon" aria-hidden="true">{icon}</span>
      <div className="adm-alert__body">{children}</div>
    </div>
  );
}
