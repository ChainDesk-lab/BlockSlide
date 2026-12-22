/**
 * Stored transaction-count state (Redis keys txcount:v1:*) and the incremental refresh.
 * A refresh runs at most every TX_REFRESH_MS and only under the lock. If the lock can't be taken
 * (another request is refreshing, or this is a Preview, where writes are refused), the stored
 * state is served unchanged.
 */
import { ExplorerError, type EtherscanClient } from "./etherscan";
import { TX_REFRESH_MS, TX_SINCE_MS } from "./config";
import { advance, emptyTxState, type TxState } from "./engine";

export const TX_STATE_KEY = "txcount:v1:state";
export const TX_LOCK_KEY = "txcount:v1:lock";
const LOCK_SECONDS = 180;
/** Blocks read per chunk: about six days on Celo at ~1 s blocks. */
export const TX_CHUNK_BLOCKS = 500_000;
/** Time spent on chunks per refresh; the route's maxDuration leaves room for this. */
export const TX_BUDGET_MS = 90_000;

import type { getRedis } from "../../../app/api/_lib/redis";
/** The client the app gets from getRedis() (guarded outside production). */
export type TxRedis = NonNullable<Awaited<ReturnType<typeof getRedis>>>;

export function parseTxState(raw: unknown): TxState | null {
  if (typeof raw !== "string") return null;
  try {
    const v = JSON.parse(raw) as Partial<TxState>;
    if (v.version !== 1 || typeof v.weeks !== "object" || v.weeks === null) return null;
    return { ...emptyTxState(), ...v, weeks: v.weeks as Record<string, number> };
  } catch {
    return null;
  }
}

export async function loadTxState(client: TxRedis): Promise<TxState> {
  try {
    return parseTxState(await client.get(TX_STATE_KEY)) ?? emptyTxState();
  } catch {
    return emptyTxState();
  }
}

export function isComplete(state: TxState): boolean {
  return state.checkpointBlock !== null && state.headBlock !== null && state.checkpointBlock >= state.headBlock;
}

/** True when the stored state is older than the refresh interval (or has never been counted). */
export function isStale(state: TxState, now: number): boolean {
  return state.updatedAt === null || now - state.updatedAt >= TX_REFRESH_MS;
}

export type RefreshResult = { state: TxState; refreshed: boolean };

/**
 * Brings the stored state up to date when it is stale. Never throws: explorer failures are stored
 * in `state.error` and the last good checkpoint is kept.
 */
export async function refreshTxState(
  client: TxRedis,
  reader: Pick<EtherscanClient, "list" | "blockAt" | "headBlock">,
  opts: { now: () => number; apiKeyPresent: boolean },
): Promise<RefreshResult> {
  const stored = await loadTxState(client);
  if (!isStale(stored, opts.now())) return { state: stored, refreshed: false };
  if (!opts.apiKeyPresent) {
    return { state: { ...stored, error: { code: "key_missing", message: "EXPLORER_API_KEY is not set, so transaction counts can't be refreshed.", at: opts.now() } }, refreshed: false };
  }

  // Lock first: refused on Preview, and it throws there, so the lock simply fails.
  let locked = false;
  try {
    locked = (await client.set(TX_LOCK_KEY, String(opts.now()), { NX: true, EX: LOCK_SECONDS })) === "OK";
  } catch {
    locked = false;
  }
  if (!locked) return { state: stored, refreshed: false };

  try {
    let state = stored;
    try {
      if (state.sinceBlock === null) {
        state = { ...state, sinceBlock: await reader.blockAt(TX_SINCE_MS, "after") };
      }
      const head = await reader.headBlock();
      state = await advance(state, reader, { head, chunkBlocks: TX_CHUNK_BLOCKS, budgetMs: TX_BUDGET_MS, now: opts.now });
    } catch (e) {
      const err = e instanceof ExplorerError ? e : new ExplorerError("unavailable", "The refresh failed.");
      state = { ...state, updatedAt: opts.now(), error: { code: err.code, message: err.message, at: opts.now() } };
    }
    await client.set(TX_STATE_KEY, JSON.stringify(state));
    return { state, refreshed: true };
  } finally {
    try { await client.del(TX_LOCK_KEY); } catch { /* expires on its own */ }
  }
}

