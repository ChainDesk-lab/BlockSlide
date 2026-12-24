/**
 * Player-facing text for submit failures. Raw viem/RPC text never reaches the player:
 * it goes to the "Report problem" details instead, after redactDetail().
 */

export const RPC_REJECTED_MESSAGE =
  "Your wallet's network rejected the transaction. Try again, or switch wallet network to Celo.";
export const SUBMIT_FAILED_MESSAGE =
  "Score submission failed. Try again, or use Report problem if it keeps happening.";

import { BaseError, HttpRequestError } from "viem";

/**
 * True when an RPC or wallet endpoint refused the request itself (HTTP 400/non-200, or an
 * "internal error" wrapper around one). viem reports these as "An internal error was received.
 * Details: Non-200 status code: '400'".
 */
export function isRpcRejection(raw: string): boolean {
  return /non-200 status code|an internal error was received|http request failed|failed to decode signed transaction|rlp:/i.test(raw);
}

/**
 * The player-facing line for a raw error message, or null when the caller should keep its own
 * handling. Only called for the fallback path, after the specific branches have had their turn.
 */
export function playerMessageFor(raw: string): string | null {
  if (isRpcRejection(raw)) return RPC_REJECTED_MESSAGE;
  if (/insufficient funds/i.test(raw)) return "Not enough CELO in this wallet to pay for gas. Add CELO, then try again.";
  if (/nonce/i.test(raw)) return "A previous transaction from this wallet is still pending. Wait for it to finish, then try again.";
  if (/fee cap|base fee|underpriced/i.test(raw)) return "Gas price changed while sending. Try again.";
  return null;
}

/**
 * Host (with port if any) of the RPC endpoint that returned the error, from viem's HttpRequestError.
 * Host only: the path, query and any key in the URL are dropped.
 */
export function rpcHostOf(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const http = error.walk((e) => e instanceof HttpRequestError) as HttpRequestError | null;
  if (!http?.url) return null;
  try { return new URL(http.url).host || null; } catch { return null; }
}

const LONG_HEX = /0x[0-9a-fA-F]{40,}/g;
const DETAIL_MAX = 160;

/**
 * Trims a raw error message for the Report problem details: long hex (addresses, signed
 * transactions, seeds) is masked, and the result is clipped. No wallet or session data is kept.
 */
export function redactDetail(raw: string): string {
  return raw.replace(LONG_HEX, "0x…").replace(/\s+/g, " ").trim().slice(0, DETAIL_MAX);
}
