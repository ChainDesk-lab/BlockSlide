/**
 * The RPC transport for the bounty daily leaderboard (server only). Reads CELO_RPC_URLS (comma-separated),
 * puts Forno first when it isn't listed, and drops duplicates and blanks. Each request goes to the first
 * endpoint that answers; a refusal (an error, including "block range is too large") moves to the next.
 */
import { fallback, http } from "viem";

export const DEFAULT_RPC = "https://forno.celo.org";

export function rpcUrlsFromEnv(value: string | undefined): string[] {
  const listed = (value ?? "").split(",").map((u) => u.trim()).filter((u) => /^https?:\/\//.test(u));
  const urls = [...new Set([DEFAULT_RPC, ...listed])];
  // Forno first: it answers the 5,000-block log windows the scan reads; a listed node keeps its place after it.
  return urls;
}

export function bountyTransport(value: string | undefined) {
  return fallback(rpcUrlsFromEnv(value).map((u) => http(u, { timeout: 15_000 })));
}
