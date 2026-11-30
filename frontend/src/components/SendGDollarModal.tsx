"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { useContractPublicClient } from "../hooks/useContractData";
import { useSendGDollar, type SendStatus } from "../hooks/useSendGDollar";
import { celoscanTx, checkSend, formatG, hasSentTo, isContractAddress, parseGAmount, sentMessage } from "../lib/sendGDollar";

/** What the player reviews: fixed when they press Review, and exactly what Send G$ sends. */
export type SendReviewData = { to: `0x${string}`; amountWei: bigint; contract: boolean; firstSend: boolean };

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab goes so focus stays in the window: the element to focus, or null to let the browser
 * move on. From outside the window (or the window itself), Tab enters at the first element and
 * Shift+Tab at the last.
 */
export function tabTarget<T>(items: readonly T[], active: T | null, shift: boolean): T | null {
  if (items.length === 0) return null;
  const i = active === null ? -1 : items.indexOf(active);
  const first = items[0];
  const last = items[items.length - 1];
  if (i === -1) return shift ? last : first;
  if (shift && i === 0) return last;
  if (!shift && i === items.length - 1) return first;
  return null;
}

/** The window's keys: Escape closes it unless a transfer is being sent; Tab and Shift+Tab stay inside it. */
export function handleDialogKey<T extends { focus(): void }>(
  e: { key: string; shiftKey: boolean; preventDefault(): void },
  ctx: { sending: boolean; close: () => void; dialog: T | null; focusables: () => T[]; active: unknown },
): void {
  if (e.key === "Escape") {
    if (!ctx.sending) ctx.close();
    return;
  }
  if (e.key !== "Tab" || !ctx.dialog) return;
  const items = ctx.focusables();
  // Nothing to focus (everything is disabled while sending): keep focus on the window itself.
  const target = items.length ? tabTarget(items, ctx.active as T | null, e.shiftKey) : ctx.dialog;
  if (target) { e.preventDefault(); target.focus(); }
}

/**
 * "Send G$": move G$ from the player's BlockSlide wallet to any Celo address. Two steps (enter,
 * then review) because a transfer can't be undone. Works for email (Magic) and browser wallets.
 * Escape closes it unless a transfer is being sent, and Tab stays inside it.
 */
export default function SendGDollarModal({ balance, onClose }: { balance: string; onClose: () => void }) {
  const { address } = useAuth();
  const publicClient = useContractPublicClient();
  const { send, status, reset } = useSendGDollar();
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [step, setStep] = useState<"form" | "checking" | "review">("form");
  const [review, setReview] = useState<SendReviewData | null>(null);
  const [touched, setTouched] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const toRef = useRef<HTMLInputElement>(null);

  // The balance comes from formatUnits, so it parses back to the exact wei amount, and Max fills it.
  const own = parseGAmount(balance);
  const balanceWei = own.ok ? own.wei : null;
  const check = checkSend({ to, amount, from: address ?? undefined, balanceWei });
  const typed = parseGAmount(amount);
  const sending = status.phase === "signing" || status.phase === "confirming";
  const checking = step === "checking";
  const overBalance = review !== null && balanceWei !== null && review.amountWei > balanceWei;

  const close = () => { if (!sending) { reset(); onClose(); } };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dialog = dialogRef.current as HTMLElement | null;
      handleDialogKey(e, {
        sending,
        close: () => { reset(); onClose(); },
        dialog,
        focusables: () => (dialog ? Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)) : []),
        active: document.activeElement,
      });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sending, reset, onClose]);

  // The form starts at the address. The review focuses the window, never Send, so a repeated Enter
  // can't send something unreviewed.
  useEffect(() => {
    if (step === "form") toRef.current?.focus();
    else if (step === "review") dialogRef.current?.focus();
  }, [step]);

  const startReview = async () => {
    setTouched(true);
    if (!check.ok || step !== "form") return;
    const { to: recipient, amountWei } = check;
    setStep("checking");
    const contract = await isContractAddress(publicClient, recipient);
    setReview({ to: recipient, amountWei, contract: contract === true, firstSend: !hasSentTo(recipient) });
    setStep("review");
  };

  const back = () => { reset(); setReview(null); setStep("form"); };

  return (
    <div className="htp-backdrop" onClick={close}>
      <div
        ref={dialogRef} className="htp-modal send-g" role="dialog" aria-modal="true" aria-labelledby="send-g-title" tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <button className="htp-close" onClick={close} aria-label="Close" disabled={sending}>✕</button>
        <p className="htp-label">Wallet</p>
        <h2 className="username-modal__title" id="send-g-title">Send G$</h2>

        {status.phase === "done" ? (
          <SendDone status={status} onClose={close} />
        ) : step === "review" && review ? (
          <SendReview review={review} status={status} overBalance={overBalance} onSend={() => void send(review.to, review.amountWei)} onBack={back} />
        ) : (
          <>
            <p className="username-modal__desc">Send G$ from your BlockSlide wallet to any wallet on Celo, such as MiniPay, MetaMask or the GoodDollar wallet.</p>
            <label className="send-g__label" htmlFor="send-g-to">Recipient address (Celo)</label>
            <input
              ref={toRef} id="send-g-to" className="rewards__input" placeholder="0x…" value={to} autoComplete="off" spellCheck={false}
              readOnly={checking} onChange={(e) => setTo(e.target.value)} onBlur={() => setTouched(true)}
              aria-invalid={touched && !check.ok && check.field === "to"}
            />
            <label className="send-g__label" htmlFor="send-g-amount">
              Amount <span className="send-g__balance">Balance: {Number(balance).toLocaleString(undefined, { maximumFractionDigits: 2 })} G$</span>
            </label>
            <div className="send-g__amount">
              <input
                id="send-g-amount" className="rewards__input" inputMode="decimal" placeholder="0.00" value={amount} autoComplete="off"
                readOnly={checking} onChange={(e) => setAmount(e.target.value)} onBlur={() => setTouched(true)}
                aria-invalid={touched && !check.ok && check.field === "amount"}
                aria-describedby={typed.ok ? "send-g-parsed" : undefined}
              />
              <button type="button" className="rewards__link" disabled={checking} onClick={() => setAmount(balance)}>Max</button>
            </div>
            {typed.ok && <p className="send-g__parsed" id="send-g-parsed">= {formatG(typed.wei)} G$</p>}
            {touched && !check.ok && <p className="send-g__error" role="alert">{check.message}</p>}
            <p className="rewards__help">You&apos;ll pay a small network fee in CELO. Only send to an address on the Celo network.</p>
            <div className="rewards__actions">
              <button className="btn btn--primary" disabled={!check.ok || checking} onClick={() => void startReview()}>
                {checking ? "Checking the address…" : "Review"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** The full address in monospace, with the 6 characters after 0x and the last 6 emphasised: the parts people compare. */
export function AddressWithEnds({ address }: { address: string }) {
  const hex = address.slice(2);
  return (
    <code className="send-g__address">
      0x<strong>{hex.slice(0, 6)}</strong>{hex.slice(6, -6)}<strong>{hex.slice(-6)}</strong>
    </code>
  );
}

export function SendReview({ review, status, overBalance, onSend, onBack }: {
  review: SendReviewData;
  status: SendStatus;
  /** The balance has dropped below the amount since Review. */
  overBalance: boolean;
  onSend: () => void;
  onBack: () => void;
}) {
  const sending = status.phase === "signing" || status.phase === "confirming";
  const sentUnconfirmed = status.phase === "error" && !!status.hash;
  return (
    <>
      <div className="send-g__summary">
        <p><span>You send</span><strong>{formatG(review.amountWei)} G$</strong></p>
        <p><span>Network</span><strong>Celo</strong></p>
        <div className="send-g__to"><span>To</span><AddressWithEnds address={review.to} /></div>
      </div>
      <p className="rewards__help send-g__paste">Paste addresses, don&apos;t type them.</p>
      {review.contract && (
        <p className="rewards__notice rewards__notice--warn">This is a contract address. Make sure it can receive G$ on Celo.</p>
      )}
      {review.firstSend && (
        <p className="rewards__notice">First time sending to this address? Send a small amount first, check that it arrives, then send the rest.</p>
      )}
      <p className="rewards__notice">Check the address carefully. Transfers can&apos;t be reversed, and BlockSlide can&apos;t recover G$ sent to a wrong address.</p>
      {overBalance && !sending && !sentUnconfirmed && (
        <p className="send-g__error" role="alert">That&apos;s more G$ than you have now. Go back and change the amount.</p>
      )}
      {status.phase === "error" && (
        <p className="send-g__error" role="alert">
          {status.message}{" "}
          {status.hash && <a href={celoscanTx(status.hash)} target="_blank" rel="noopener noreferrer">Celoscan ↗</a>}
        </p>
      )}
      <div className="rewards__actions">
        <button className="btn btn--primary" disabled={sending || sentUnconfirmed || overBalance} onClick={onSend}>
          {status.phase === "signing" ? "Confirm in your wallet…" : status.phase === "confirming" ? "Sending…" : "Send G$"}
        </button>
        <button className="rewards__link" disabled={sending} onClick={onBack}>Back</button>
      </div>
    </>
  );
}

/** After the transfer has confirmed: what was sent and to whom, from the transfer itself. */
export function SendDone({ status, onClose }: { status: Extract<SendStatus, { phase: "done" }>; onClose: () => void }) {
  return (
    <>
      <p className="rewards__notice rewards__notice--ok" role="status">{sentMessage(status.to, status.amountWei)}</p>
      <p className="rewards__help"><a href={celoscanTx(status.hash)} target="_blank" rel="noopener noreferrer">View the transaction on Celoscan ↗</a></p>
      <div className="rewards__actions"><button className="btn btn--primary" autoFocus onClick={onClose}>Done</button></div>
    </>
  );
}
