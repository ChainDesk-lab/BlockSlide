/**
 * GET /api/txcount: onchain transactions for Season 5 (method and addresses: src/lib/txcount/config.ts).
 *
 * Counts are stored per endpoint (12 address × endpoint pairs, each with its own checkpoint). A stale
 * read makes at most TX_MAX_CALLS Etherscan calls, one second apart, at most once per TX_REFRESH_MS,
 * under a lock. The key is read from the environment only and never returned or logged. Preview
 * serves the stored state, because its Redis writes are refused.
 */
import { NextResponse } from "next/server";
import { getRedis } from "../_lib/redis";
import { EtherscanClient } from "../../../src/lib/txcount/etherscan";
import { TX_ADDRESSES, TX_CHAIN_ID, TX_PAUSE_MS, TX_REFRESH_MS } from "../../../src/lib/txcount/config";
import { isComplete, summarize, utcDay, ENDPOINTS, endpointDone } from "../../../src/lib/txcount/engine";
import { redisTxStore, refreshTxState } from "../../../src/lib/txcount/refresh";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 120;

const noStore = { "Cache-Control": "no-store" };

export async function GET() {
  const client = await getRedis();
  if (!client) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: noStore });

  const apiKey = process.env.EXPLORER_API_KEY || undefined;
  const reader = new EtherscanClient({ apiKey, chainId: TX_CHAIN_ID, delayMs: TX_PAUSE_MS });
  let result;
  try {
    result = await refreshTxState(redisTxStore(client), reader, { now: () => Date.now(), apiKeyPresent: Boolean(apiKey) });
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: noStore });
  }
  const { state } = result;
  const now = Date.now();
  const summary = summarize(state, now);
  const callsToday = state.daily.date === utcDay(now) ? state.daily.calls : 0;

  return NextResponse.json(
    {
      ...summary,
      complete: isComplete(state),
      endpointsDone: ENDPOINTS.filter((ep) => endpointDone(state, ep)).length,
      endpointCount: ENDPOINTS.length,
      headBlock: state.headBlock,
      updatedAt: state.updatedAt,
      refreshEveryMs: TX_REFRESH_MS,
      addressCount: TX_ADDRESSES.length,
      callsToday,
      error: state.error ? { code: state.error.code, message: state.error.message } : null,
    },
    { headers: noStore },
  );
}
