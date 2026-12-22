/**
 * Stored transaction-count state (Redis keys txcount:v1:*) and the incremental refresh.
 *
 * A refresh runs at most every TX_REFRESH_MS, under a lock. It goes round the 12 endpoints one
 * chunk at a time, saving after each chunk, and stops at the call cap, the time budget, or the
 * first rate-limit or quota error. On a stop the last good figures stay and the error is recorded.
 * If the lock can't be taken (another request is refreshing, or this is a Preview, where writes
 * are refused), the stored state is served unchanged.
 */
import type { getRedis } from "../../../app/api/_lib/redis";
import { ExplorerError } from "./etherscan";
import { TX_BUDGET_MS, TX_CHUNK_BLOCKS, TX_MAX_CALLS, TX_REFRESH_MS, TX_SINCE_MS } from "./config";
import { ENDPOINTS, advanceChunk, emptyTxState, endpointDone, rollDaily, type SeenStore, type TxReader, type TxState } from "./engine";

/** The client the app gets from getRedis() (guarded outside production). */
export type TxRedis = NonNullable<Awaited<ReturnType<typeof getRedis>>>;

export const TX_STATE_KEY = "txcount:v1:state";
export const TX_LOCK_KEY = "txcount:v1:lock";
/** transaction hash -> its week label, for every counted transaction. */
export const TX_SEEN_KEY = "txcount:v1:seen";
const LOCK_SECONDS = 300;
const SEEN_BATCH = 200;

export interface TxStore {
  load(): Promise<TxState>;
  save(state: TxState): Promise<void>;
  /** True if the lock was taken. */
  lock(): Promise<boolean>;
  unlock(): Promise<void>;
  seen: SeenStore;
}

export function parseTxState(raw: unknown): TxState | null {
  if (typeof raw !== "string") return null;
  try {
    const v = JSON.parse(raw) as Partial<TxState>;
    if (v.version !== 2 || typeof v.weeks !== "object" || v.weeks === null) return null;
    return { ...emptyTxState(), ...v } as TxState;
  } catch {
    return null;
  }
}

function redisSeen(client: TxRedis): SeenStore {
  return {
    async addNew(entries) {
      const fresh = new Set<string>();
      for (let i = 0; i < entries.length; i += SEEN_BATCH) {
        const batch = entries.slice(i, i + SEEN_BATCH);
        const m = client.multi();
        for (const e of batch) m.hSetNX(TX_SEEN_KEY, e.hash, e.week);
        const replies = (await m.exec()) as unknown[];
        batch.forEach((e, j) => { if (Number(replies[j]) === 1) fresh.add(e.hash); });
      }
      return fresh;
    },
  };
}

/** The Redis-backed store. Load errors propagate, so a failed read can never overwrite saved counts. */
export function redisTxStore(client: TxRedis): TxStore {
  return {
    async load() {
      return parseTxState(await client.get(TX_STATE_KEY)) ?? emptyTxState();
    },
    async save(state) {
      await client.set(TX_STATE_KEY, JSON.stringify(state));
    },
    async lock() {
      try {
        return (await client.set(TX_LOCK_KEY, String(Date.now()), { NX: true, EX: LOCK_SECONDS })) === "OK";
      } catch {
        return false;
      }
    },
    async unlock() {
      try { await client.del(TX_LOCK_KEY); } catch { /* expires on its own */ }
    },
    seen: redisSeen(client),
  };
}

export type RefreshResult = { state: TxState; refreshed: boolean };

/** The reader as the refresh uses it: chunk reads plus the calls that set the range. */
export interface RefreshReader extends TxReader {
  blockAt(ms: number, closest: "before" | "after"): Promise<number>;
  headBlock(): Promise<number>;
  readonly callCount: number;
}

/**
 * Brings the stored state up to date when it is stale. Never throws on explorer failures: they are
 * stored in `state.error` and the last good checkpoints and counts are kept.
 */
export async function refreshTxState(
  store: TxStore,
  reader: RefreshReader,
  opts: { now: () => number; apiKeyPresent: boolean },
): Promise<RefreshResult> {
  const stored = await store.load();
  const now = opts.now();
  if (stored.updatedAt !== null && now - stored.updatedAt < TX_REFRESH_MS) return { state: stored, refreshed: false };
  if (!opts.apiKeyPresent) {
    return {
      state: { ...stored, error: { code: "key_missing", message: "EXPLORER_API_KEY is not set, so transaction counts can't be refreshed.", at: now } },
      refreshed: false,
    };
  }
  if (!(await store.lock())) return { state: stored, refreshed: false };

  const startCalls = reader.callCount;
  const deadline = now + TX_BUDGET_MS;
  let state: TxState = { ...stored, daily: rollDaily(stored.daily, now) };
  try {
    try {
      if (state.sinceBlock === null) state = { ...state, sinceBlock: await reader.blockAt(TX_SINCE_MS, "after") };
      state = { ...state, headBlock: await reader.headBlock() };

      let stop = false;
      while (!stop && ENDPOINTS.some((ep) => !endpointDone(state, ep))) {
        for (const ep of ENDPOINTS) {
          if (endpointDone(state, ep)) continue;
          if (opts.now() >= deadline || reader.callCount - startCalls >= TX_MAX_CALLS) { stop = true; break; }
          state = await advanceChunk(state, ep, reader, store.seen, TX_CHUNK_BLOCKS);
          await store.save(state);
        }
      }
      state = { ...state, error: null, updatedAt: opts.now() };
    } catch (e) {
      const err = e instanceof ExplorerError ? e : new ExplorerError("unavailable", "The refresh failed.");
      state = { ...state, updatedAt: opts.now(), error: { code: err.code, message: err.message, at: opts.now() } };
    }

    const used = reader.callCount - startCalls;
    state = { ...state, daily: { date: state.daily.date, calls: state.daily.calls + used } };
    console.log(
      `[txcount] refresh made ${used} calls; ${state.daily.calls} today (${state.daily.date} UTC)` +
        (state.error ? `; stopped: ${state.error.code}` : ""),
    );
    await store.save(state);
    return { state, refreshed: true };
  } finally {
    await store.unlock();
  }
}
