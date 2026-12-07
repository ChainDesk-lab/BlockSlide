"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { useAuthSelection } from "../contexts/AuthSelectionContext";
import { useContractPublicClient } from "../hooks/useContractData";
import { useGDollarBalance } from "../hooks/useGDollarBalance";
import { formatUnits } from "viem";
import SendGDollarModal from "./SendGDollarModal";
import { SEND_GDOLLAR_ENABLED, SEND_PAUSED_MESSAGE } from "../lib/constants";

export default function WalletButton() {
  const { address, logout, authType } = useAuth();
  const { setSelectedAuth } = useAuthSelection();
  const publicClient = useContractPublicClient();
  const { balance: gDollarBalance, refetch: refetchGDollar } = useGDollarBalance();
  const [celoBalance, setCeloBalance] = useState<string>("0");
  const [isOpen, setIsOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Fetch CELO balance
  useEffect(() => {
    if (!address || !publicClient) return;

    const fetchBalance = async () => {
      try {
        const balance = await publicClient.getBalance({ address: address as `0x${string}` });
        setCeloBalance(formatUnits(balance, 18));
      } catch (err) {
        console.error("Error fetching CELO balance:", err);
      }
    };

    fetchBalance();
    // Refresh balance every 10 seconds
    const interval = setInterval(fetchBalance, 10000);
    return () => clearInterval(interval);
  }, [address, publicClient]);

  // Refetch G$ balance after any event that changes it:
  // scoreSubmitted = game milestone reward paid
  // gdBalanceChanged = UBI claim or shop purchase completed
  useEffect(() => {
    const handleChange = async () => {
      await new Promise((r) => setTimeout(r, 1500));
      await refetchGDollar();
    };

    window.addEventListener("scoreSubmitted", handleChange);
    window.addEventListener("gdBalanceChanged", handleChange);
    return () => {
      window.removeEventListener("scoreSubmitted", handleChange);
      window.removeEventListener("gdBalanceChanged", handleChange);
    };
  }, [refetchGDollar]);

  // Close the dropdown on outside click or Escape
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isOpen]);

  if (!address) return null;

  const short = `${address.slice(0, 6)}…${address.slice(-4)}`;
  const balanceShort = parseFloat(celoBalance).toFixed(3);

  return (
    <div className="wallet-button-container" ref={containerRef}>
      <button
        className={`btn btn--xs wallet-button${isOpen ? " wallet-button--open" : ""}`}
        onClick={() => setIsOpen(!isOpen)}
        title="View balances, address & sign out"
        aria-haspopup="true"
        aria-expanded={isOpen}
      >
        <span className="wallet-button__balance" title={`${celoBalance} CELO`}>
          {balanceShort} Ⓒ
        </span>
        <span className="wallet-button__divider" aria-hidden="true" />
        <span className="wallet-button__address">{short}</span>
        <svg
          className="wallet-button__chevron"
          width="10"
          height="10"
          viewBox="0 0 10 6"
          fill="none"
          aria-hidden="true"
        >
          <path d="M1 1L5 5L9 1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {isOpen && (
        <div className="wallet-dropdown">
          <div className="wallet-dropdown__content">
            <div className="wallet-dropdown__section">
              <label className="wallet-dropdown__label">Wallet Address</label>
              <div className="wallet-dropdown__value">
                <code>{address}</code>
              </div>
            </div>

            <div className="wallet-dropdown__section">
              <label className="wallet-dropdown__label">CELO Balance</label>
              <div className="wallet-dropdown__value">
                {balanceShort} Ⓒ
              </div>
            </div>

            <div className="wallet-dropdown__section">
              <label className="wallet-dropdown__label">G$ Balance</label>
              <div className="wallet-dropdown__value">
                {gDollarBalance ? parseFloat(gDollarBalance).toFixed(2) : "0.00"} G$
              </div>
              <SendGDollarEntry
                balance={gDollarBalance}
                onOpen={() => { setIsOpen(false); setSendOpen(true); }}
              />
            </div>

            <div className="wallet-dropdown__section">
              <label className="wallet-dropdown__label">Auth Method</label>
              <div className="wallet-dropdown__value">
                {authType === "magic" ? "Magic.link Email" : authType === "minipay" ? "Web3 Wallet" : "Unknown"}
              </div>
            </div>

            <button
              className="btn btn--sm btn--danger"
              onClick={async () => {
                setIsOpen(false);
                // Reset to email auth tab and clear all state on logout
                setSelectedAuth("email");
                await logout();
              }}
            >
              Sign Out
            </button>
          </div>
        </div>
      )}
      {sendOpen && SEND_GDOLLAR_ENABLED && <SendGDollarModal balance={gDollarBalance || "0"} onClose={() => setSendOpen(false)} />}
    </div>
  );
}

/**
 * The wallet menu's "Send G$" button. While sending is switched off
 * (NEXT_PUBLIC_SEND_GDOLLAR_ENABLED=false) the button is gone and the menu says so instead.
 */
export function SendGDollarEntry({ balance, onOpen }: { balance: string | null | undefined; onOpen: () => void }) {
  if (!SEND_GDOLLAR_ENABLED) return <p className="wallet-dropdown__paused" role="status">{SEND_PAUSED_MESSAGE}</p>;
  return (
    <button className="btn btn--sm btn--secondary wallet-dropdown__send" onClick={onOpen} disabled={!balance || Number(balance) <= 0}>
      Send G$
    </button>
  );
}
