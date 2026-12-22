/**
 * GET /api/txcount: onchain transactions for Season 5 (method and addresses: src/lib/txcount/config.ts).
 *
 * A stale read advances the stored count under a lock, at most every 10 minutes. The key is read
 * from the environment only and never returned or logged. Preview serves the stored state, because
 * its Redis writes are refused.
 */
import { NextResponse } from "next/server";
import { getRedis } from "../_lib/redis";
import { EtherscanClient } from "../../../src/lib/txcount/etherscan";
import { TX_ADDRESSES, TX_CHAIN_ID, TX_REFRESH_MS } from "../../../src/lib/txcount/config";
import { summarize } from "../../../src/lib/txcount/engine";
import { isComplete, refreshTxState } from "../../../src/lib/txcount/refresh";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 120;

const noStore = { "Cache-Control": "no-store" };

export async function GET() {
  const client = await getRedis();
  if (!client) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: noStore });

  const apiKey = process.env.EXPLORER_API_KEY || undefined;
  const reader = new EtherscanClient({ apiKey, chainId: TX_CHAIN_ID });
  const now = Date.now();
  const { state } = await refreshTxState(client, reader, { now: () => Date.now(), apiKeyPresent: Boolean(apiKey) });

  const summary = summarize(state, now);
  return NextResponse.json(
    {
      ...summary,
      complete: isComplete(state),
      checkpointBlock: state.checkpointBlock,
      headBlock: state.headBlock,
      updatedAt: state.updatedAt,
      refreshEveryMs: TX_REFRESH_MS,
      addressCount: TX_ADDRESSES.length,
      error: state.error ? { code: state.error.code, message: state.error.message } : null,
    },
    { headers: noStore },
  );
}
