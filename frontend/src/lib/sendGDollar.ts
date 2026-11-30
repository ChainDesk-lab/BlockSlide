/**
 * Checks for sending G$ out of a player's wallet (the "Send G$" option in the wallet menu).
 * Pure functions, so every rule is tested without a wallet.
 *
 * The send is a plain G$ ERC-20 transfer on Celo, signed by the player's own wallet: an email
 * (Magic) wallet through the same signer the game uses, a browser wallet through wagmi.
 */
import { formatUnits, getAddress, parseUnits } from "viem";
import { SEND_G_BLOCKED_RECIPIENTS } from "./constants";

export const G_DECIMALS = 18;

export type SendCheck =
  | { ok: true; to: `0x${string}`; amountWei: bigint }
  | { ok: false; field: "to" | "amount"; message: string };

export type AmountParse = { ok: true; wei: bigint } | { ok: false; message: string };

// ── The address ───────────────────────────────────────────────────────────────

/** Exactly 0x and 40 hex digits. Spaces, zero-width and look-alike Unicode characters don't match. */
const ADDRESS_SHAPE = /^0x[0-9a-fA-F]{40}$/;

export const CHECKSUM_TYPO =
  "This address has a typo: its capital letters don't match. Copy it again from the wallet you're sending to.";

function checkAddress(input: string): { ok: true; to: `0x${string}` } | { ok: false; message: string } {
  const raw = input.trim();
  if (!raw) return { ok: false, message: "Enter the wallet address to send to." };
  if (!ADDRESS_SHAPE.test(raw)) {
    if (/[ \t\r\n]/.test(raw)) {
      return { ok: false, message: "That address has a space in it. Copy it again from the wallet you're sending to." };
    }
    if (/[^\x21-\x7e]/.test(raw)) {
      return { ok: false, message: "That address has a hidden or look-alike character in it. Copy it again from the wallet you're sending to." };
    }
    return { ok: false, message: "That isn't a valid wallet address. It should start with 0x and have 42 characters." };
  }
  const to = getAddress(raw.toLowerCase());
  // Mixed case is an EIP-55 checksum, and a mistyped or swapped character almost always breaks it.
  // All lower case or all upper case carries no checksum, so there's nothing to compare.
  const hex = raw.slice(2);
  if (hex !== hex.toLowerCase() && hex !== hex.toUpperCase() && raw !== to) return { ok: false, message: CHECKSUM_TYPO };
  return { ok: true, to };
}

// ── The amount ────────────────────────────────────────────────────────────────

const ENTER_AMOUNT = "Enter an amount, like 100 or 12.5.";
/** Digits, then optionally a point and 1 to 18 digits. Checked before parseUnits sees anything. */
const PLAIN_AMOUNT = /^\d+(\.\d{1,18})?$/;

/**
 * Parses a typed amount into wei. "12.5" and "12,5" (a decimal comma) are 12.5; "1,000" is
 * refused, since it could mean 1000 or 1.0; so is anything else that isn't digits with at most
 * one point and 18 decimals ("1,000.50", "1e3", "-5", ".5", "5.").
 */
export function parseGAmount(input: string): AmountParse {
  let s = input.trim();
  if (!s) return { ok: false, message: ENTER_AMOUNT };
  const grouped = /^(\d+),(\d{3})$/.exec(s);
  if (grouped) {
    const [, whole, part] = grouped;
    const asThousands = `${whole}${part}`.replace(/^0+(?=\d)/, "");
    return { ok: false, message: `Did you mean ${asThousands} or ${whole}.${part}? Type the amount without a comma, like 1000 or 1.5.` };
  }
  if (/^\d+,\d{1,18}$/.test(s)) s = s.replace(",", ".");
  if (!PLAIN_AMOUNT.test(s)) {
    if (/^\d+[.,]\d{19,}$/.test(s)) return { ok: false, message: "G$ has at most 18 decimal places." };
    if (s.includes(",")) return { ok: false, message: "Type the amount without a comma, like 1000 or 1.5." };
    return { ok: false, message: ENTER_AMOUNT };
  }
  return { ok: true, wei: parseUnits(s, G_DECIMALS) };
}

/** An amount exactly as it will be sent, written the way it's typed: 12.5, 1000, 0.000001. */
export const formatG = (wei: bigint) => formatUnits(wei, G_DECIMALS);

// ── The whole send ────────────────────────────────────────────────────────────

export function checkSend(input: { to: string; amount: string; from: string | undefined; balanceWei: bigint | null }): SendCheck {
  const address = checkAddress(input.to);
  if (!address.ok) return { ok: false, field: "to", message: address.message };
  const { to } = address;
  if (/^0x0{40}$/i.test(to)) return { ok: false, field: "to", message: "That's the zero address. G$ sent there is lost." };
  const blocked = SEND_G_BLOCKED_RECIPIENTS[to.toLowerCase()];
  if (blocked) return { ok: false, field: "to", message: blocked };
  if (input.from && to.toLowerCase() === input.from.toLowerCase()) {
    return { ok: false, field: "to", message: "That's your own BlockSlide wallet. Enter a different address." };
  }

  const amount = parseGAmount(input.amount);
  if (!amount.ok) return { ok: false, field: "amount", message: amount.message };
  if (amount.wei <= 0n) return { ok: false, field: "amount", message: "The amount must be more than 0." };
  if (input.balanceWei !== null && amount.wei > input.balanceWei) {
    return { ok: false, field: "amount", message: "That's more G$ than you have." };
  }
  return { ok: true, to, amountWei: amount.wei };
}

// ── Before sending: is the recipient a contract? ─────────────────────────────

/** An EIP-7702 delegated account's code: 0xef0100 and an address. It's still a wallet with its own key. */
const DELEGATED_ACCOUNT = /^0xef0100[0-9a-f]{40}$/i;

type CodeReader = { getCode: (args: { address: `0x${string}` }) => Promise<`0x${string}` | undefined> };

/**
 * Whether `to` has contract code on Celo: true or false, or null when that couldn't be read within
 * `timeoutMs`. Never throws. It's only a warning: a contract can be a fine recipient (a Safe, say),
 * so a transfer to one isn't refused.
 */
export async function isContractAddress(client: CodeReader | undefined, to: `0x${string}`, timeoutMs = 3_000): Promise<boolean | null> {
  if (!client) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    const code = await Promise.race([client.getCode({ address: to }).catch(() => null), deadline]);
    if (code === null) return null;
    if (!code || code === "0x") return false;
    return !DELEGATED_ACCOUNT.test(code);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── Addresses already sent to this session ───────────────────────────────────
// Until a first send to an address has gone through, the review suggests sending a small amount
// first. Kept in memory: a reload starts the session again, which only brings the suggestion back.

const sentThisSession = new Set<string>();

export function markSentTo(to: string): void {
  sentThisSession.add(to.toLowerCase());
}

export function hasSentTo(to: string): boolean {
  return sentThisSession.has(to.toLowerCase());
}

// ── Display ───────────────────────────────────────────────────────────────────

/** "0x1234…abcd" for confirmations. */
export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** The done message, built from what was actually sent: "Sent 12.5 G$ to 0x1234…abcd". */
export const sentMessage = (to: string, amountWei: bigint) => `Sent ${formatG(amountWei)} G$ to ${shortAddress(to)}`;

export const celoscanTx = (hash: string) => `https://celoscan.io/tx/${hash}`;
