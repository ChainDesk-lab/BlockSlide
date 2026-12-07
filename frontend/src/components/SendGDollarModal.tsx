"use client";

import { useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { useSendGDollar, type SendStatus } from "../hooks/useSendGDollar";
import { SEND_GDOLLAR_ENABLED, SEND_PAUSED_MESSAGE } from "../lib/constants";
import { celoscanTx, checkSend, exactG, parseGAmount, shortAddress } from "../lib/sendGDollar";

/**
 * "Send G$": move G$ from the player's BlockSlide wallet to any Celo address. Two steps because a
 * transfer can't be undone: enter, then confirm a summary with the full recipient address and the
 * exact amount; only "Confirm and send" asks the wallet to sign. Works for email (Magic) and
 * browser wallets. While sending is switched off (NEXT_PUBLIC_SEND_GDOLLAR_ENABLED), it only says so.
 */
export default function SendGDollarModal({ balance, onClose }: { balance: string; onClose: () => void }) {
  const { address } = useAuth();
  const { send, status, reset } = useSendGDollar();
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [touched, setTouched] = useState(false);

  // The balance comes from formatUnits, so it parses back to the exact wei amount.
  const balanceWei = parseGAmount(balance);
  const check = checkSend({ to, amount, from: address ?? undefined, balanceWei });
  const busy = status.phase === "signing" || status.phase === "confirming";
  const done = status.phase === "done";

  const close = () => { if (!busy) { reset(); onClose(); } };

  return (
    <div className="htp-backdrop" role="dialog" aria-modal="true" aria-label="Send G$" onClick={close}>
      <div className="htp-modal send-g" onClick={(e) => e.stopPropagation()}>
        <button className="htp-close" onClick={close} aria-label="Close" disabled={busy}>✕</button>
        <p className="htp-label">Wallet</p>
        <h2 className="username-modal__title">Send G$</h2>

        {!SEND_GDOLLAR_ENABLED ? (
          <>
            <p className="rewards__notice" role="status">{SEND_PAUSED_MESSAGE}. Your G$ is safe in your wallet.</p>
            <div className="rewards__actions"><button className="btn btn--primary" onClick={close}>Close</button></div>
          </>
        ) : done ? (
          <>
            <p className="rewards__notice rewards__notice--ok">
              Sent! The G$ is on its way to {check.ok ? shortAddress(check.to) : "the address you entered"}.
            </p>
            <p className="rewards__help"><a href={celoscanTx(status.hash)} target="_blank" rel="noopener noreferrer">View the transaction on Celoscan ↗</a></p>
            <div className="rewards__actions"><button className="btn btn--primary" onClick={close}>Done</button></div>
          </>
        ) : step === "form" || !check.ok ? (
          <>
            <p className="username-modal__desc">Send G$ from your BlockSlide wallet to any wallet on Celo, such as MiniPay, MetaMask or the GoodDollar wallet.</p>
            <label className="send-g__label" htmlFor="send-g-to">Recipient address (Celo)</label>
            <input
              id="send-g-to" className="rewards__input" placeholder="0x…" value={to} autoComplete="off" spellCheck={false}
              onChange={(e) => setTo(e.target.value)} onBlur={() => setTouched(true)}
              aria-invalid={touched && !check.ok && check.field === "to"}
            />
            <label className="send-g__label" htmlFor="send-g-amount">
              Amount <span className="send-g__balance">Balance: {Number(balance).toLocaleString(undefined, { maximumFractionDigits: 2 })} G$</span>
            </label>
            <div className="send-g__amount">
              <input
                id="send-g-amount" className="rewards__input" inputMode="decimal" placeholder="0.00" value={amount}
                onChange={(e) => setAmount(e.target.value)} onBlur={() => setTouched(true)}
                aria-invalid={touched && !check.ok && check.field === "amount"}
              />
              <button type="button" className="rewards__link" onClick={() => setAmount(balance)}>Max</button>
            </div>
            {touched && !check.ok && <p className="send-g__error" role="alert">{check.message}</p>}
            <p className="rewards__help">You&apos;ll pay a small network fee in CELO. Only send to an address on the Celo network.</p>
            <div className="rewards__actions">
              <button className="btn btn--primary" disabled={!check.ok} onClick={() => { setTouched(true); if (check.ok) setStep("confirm"); }}>Review</button>
            </div>
          </>
        ) : (
          <SendConfirmation
            to={check.to}
            amountWei={check.amountWei}
            status={status}
            onSend={() => void send(check.to, check.amountWei)}
            onBack={() => { reset(); setStep("form"); }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The confirm step: the full recipient address and the exact amount, shown before the wallet is
 * asked to sign. Only "Confirm and send" sends.
 */
export function SendConfirmation({ to, amountWei, status, onSend, onBack }: {
  to: `0x${string}`;
  amountWei: bigint;
  status: SendStatus;
  onSend: () => void;
  onBack: () => void;
}) {
  const busy = status.phase === "signing" || status.phase === "confirming";
  return (
    <>
      <p className="send-g__step">Confirm the transfer</p>
      <div className="send-g__summary" data-testid="send-g-confirm">
        <p><span>You send</span><strong>{exactG(amountWei)} G$</strong></p>
        <p><span>To</span><code className="send-g__full-address">{to}</code></p>
        <p><span>Network</span><strong>Celo</strong></p>
      </div>
      <p className="rewards__notice">
        Check every character of the address against the wallet you&apos;re sending to. Transfers can&apos;t be reversed, and
        BlockSlide can&apos;t recover G$ sent to a wrong address.
      </p>
      {status.phase === "error" && (
        <p className="send-g__error" role="alert">
          {status.message}{" "}
          {status.hash && <a href={celoscanTx(status.hash)} target="_blank" rel="noopener noreferrer">Celoscan ↗</a>}
        </p>
      )}
      <div className="rewards__actions">
        <button className="btn btn--primary" disabled={busy || (status.phase === "error" && !!status.hash)} onClick={onSend}>
          {status.phase === "signing" ? "Confirm in your wallet…" : status.phase === "confirming" ? "Sending…" : "Confirm and send"}
        </button>
        <button className="rewards__link" disabled={busy} onClick={onBack}>Back</button>
      </div>
    </>
  );
}
