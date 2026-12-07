/**
 * Checks for sending G$ out of a player's wallet (the "Send G$" option in the wallet menu).
 * Pure functions, so every rule is tested without a wallet.
 *
 * The send is a plain G$ ERC-20 transfer on Celo, signed by the player's own wallet: an email
 * (Magic) wallet through the same signer the game uses, a browser wallet through wagmi.
 */
import { formatUnits, getAddress, parseUnits } from "viem";
import { GAME2048_ADDRESS, G_DOLLAR_ADDRESS } from "./constants";

export const G_DECIMALS = 18;

export type SendCheck =
  | { ok: true; to: `0x${string}`; amountWei: bigint }
  | { ok: false; field: "to" | "amount"; message: string };

/**
 * Addresses that accept a G$ transfer but would lose it: the token itself and the game
 * contract (the game can't credit a direct transfer to anyone).
 */
const BLOCKED: Record<string, string> = {
  [G_DOLLAR_ADDRESS.toLowerCase()]: "That's the G$ token contract. G$ sent there is lost. Use a wallet address.",
  [GAME2048_ADDRESS.toLowerCase()]: "That's the BlockSlide game contract. G$ sent there can't be returned. Use a wallet address.",
};

/** Exactly 0x and 40 hex digits: spaces, look-alike or hidden characters never match. */
const ADDRESS_SHAPE = /^0x[0-9a-fA-F]{40}$/;

export const CHECKSUM_MISMATCH =
  "This address has a typo: its capital letters don't match the address's checksum. Copy it again from the wallet you're sending to.";
export const COMMA_IN_AMOUNT = "Use a dot for decimals, e.g. 12.5";

/**
 * The recipient, accepted only when it can't hide a typo: all lower case (no checksum to compare),
 * or written with a valid EIP-55 checksum. Any other mix of capitals, including all capitals, is
 * refused, because a mistyped or swapped character almost always breaks the checksum.
 */
export function checkAddress(input: string): { ok: true; to: `0x${string}` } | { ok: false; message: string } {
  const raw = input.trim();
  if (!raw) return { ok: false, message: "Enter the wallet address to send to." };
  if (!ADDRESS_SHAPE.test(raw)) {
    return { ok: false, message: "That isn't a valid wallet address. It should start with 0x and have 42 characters." };
  }
  const to = getAddress(raw.toLowerCase());
  if (raw.slice(2) !== raw.slice(2).toLowerCase() && raw !== to) return { ok: false, message: CHECKSUM_MISMATCH };
  return { ok: true, to };
}

/**
 * Parses a typed amount ("12", "12.5", ".5") into wei, or null if it isn't a valid amount. A comma
 * is never accepted: "12,5" could mean 12.5 or 125, so checkSend asks for a dot instead.
 */
export function parseGAmount(input: string): bigint | null {
  const s = input.trim();
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return null;
  const [, frac = ""] = s.split(".");
  if (frac.length > G_DECIMALS) return null;
  try {
    return parseUnits(s, G_DECIMALS);
  } catch {
    return null;
  }
}

export function checkSend(input: { to: string; amount: string; from: string | undefined; balanceWei: bigint | null }): SendCheck {
  const address = checkAddress(input.to);
  if (!address.ok) return { ok: false, field: "to", message: address.message };
  const { to } = address;
  if (/^0x0{40}$/i.test(to)) return { ok: false, field: "to", message: "That's the zero address. G$ sent there is lost." };
  const blocked = BLOCKED[to.toLowerCase()];
  if (blocked) return { ok: false, field: "to", message: blocked };
  if (input.from && to.toLowerCase() === input.from.toLowerCase()) {
    return { ok: false, field: "to", message: "That's your own BlockSlide wallet. Enter a different address." };
  }

  if (input.amount.includes(",")) return { ok: false, field: "amount", message: COMMA_IN_AMOUNT };
  const amountWei = parseGAmount(input.amount);
  if (amountWei === null) return { ok: false, field: "amount", message: "Enter an amount, like 100 or 12.5." };
  if (amountWei <= 0n) return { ok: false, field: "amount", message: "The amount must be more than 0." };
  if (input.balanceWei !== null && amountWei > input.balanceWei) {
    return { ok: false, field: "amount", message: "That's more G$ than you have." };
  }
  return { ok: true, to, amountWei };
}

/** An amount exactly as it will be sent, never rounded: "12.5", "1000", "0.000001". */
export const exactG = (wei: bigint) => formatUnits(wei, G_DECIMALS);

/** "0x1234…abcd" for short mentions; the confirmation always shows the full address. */
export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export const celoscanTx = (hash: string) => `https://celoscan.io/tx/${hash}`;
