/**
 * Counting for the onchain transaction panel. Pure except for the reader and seen-store it is given.
 *
 * A transaction counts once, under its hash, if any registered address is its sender or recipient
 * in a normal transaction, an internal transaction or a token transfer. Each address × endpoint
 * (12 of them) keeps its own checkpoint, the last block it has read. A transaction can appear on
 * several endpoints, and in different refreshes, so every counted hash is recorded in a seen-store;
 * a hash is counted only the first time it is added. History is never read twice.
 */
import { TX_ACTIONS, type TxAction, type TxRow } from "./etherscan";
import { TX_ADDRESSES, TX_GOAL, TX_SINCE_MS } from "./config";

export const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

export interface TxReader {
  list(action: TxAction, address: string, from: number, to: number): Promise<TxRow[]>;
}

/** Sunday 00:00 UTC on or before `ms`. */
export function weekStartMs(ms: number): number {
  const d = new Date(ms);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return midnight - d.getUTCDay() * DAY_MS;
}

/** Week label: the UTC date of its Sunday, YYYY-MM-DD. */
export function weekKey(ms: number): string {
  return new Date(weekStartMs(ms)).toISOString().slice(0, 10);
}

/** UTC calendar day, YYYY-MM-DD. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Distinct transactions (hash -> timestamp in ms) that touch any of `addresses` in blocks
 * [from, to]. Duplicates across addresses and across the three record kinds count once.
 */
export async function collectRange(
  reader: TxReader,
  from: number,
  to: number,
  addresses: readonly string[] = TX_ADDRESSES,
): Promise<Map<string, number>> {
  const seen = new Map<string, number>();
  for (const address of addresses) {
    for (const action of TX_ACTIONS) {
      const rows = await reader.list(action, address, from, to);
      for (const r of rows) {
        if (!r.hash || seen.has(r.hash)) continue;
        seen.set(r.hash, r.timeStamp * 1000);
      }
    }
  }
  return seen;
}

export interface Endpoint { address: string; action: TxAction }
export const ENDPOINTS: readonly Endpoint[] = TX_ADDRESSES.flatMap((address) => TX_ACTIONS.map((action) => ({ address, action })));
export const endpointKey = (e: Endpoint): string => `${e.address}:${e.action}`;

/** Records transaction hashes; `addNew` returns the ones that were not recorded before. */
export interface SeenStore {
  addNew(entries: Array<{ hash: string; week: string }>): Promise<Set<string>>;
}

export interface TxState {
  version: 2;
  /** First block at or after TX_SINCE. Null until resolved. */
  sinceBlock: number | null;
  /** Head block seen at the last refresh. */
  headBlock: number | null;
  /** endpointKey -> last block read for that endpoint. */
  checkpoints: Record<string, number>;
  /** Week label -> count of transactions in that week. */
  weeks: Record<string, number>;
  /** When the last refresh finished (ms). Null until the first one. */
  updatedAt: number | null;
  error: { code: string; message: string; at: number } | null;
  /** Etherscan calls made today (UTC). */
  daily: { date: string; calls: number };
}

export function emptyTxState(): TxState {
  return {
    version: 2, sinceBlock: null, headBlock: null, checkpoints: {}, weeks: {},
    updatedAt: null, error: null, daily: { date: "", calls: 0 },
  };
}

/** The day's call count, reset when the UTC day changes. */
export function rollDaily(daily: TxState["daily"], now: number): TxState["daily"] {
  const date = utcDay(now);
  return daily.date === date ? daily : { date, calls: 0 };
}

/** First block this endpoint still has to read. */
export function nextStart(state: TxState, ep: Endpoint): number {
  if (state.sinceBlock === null) throw new Error("the start block is not known yet");
  return (state.checkpoints[endpointKey(ep)] ?? state.sinceBlock - 1) + 1;
}

export function endpointDone(state: TxState, ep: Endpoint): boolean {
  return state.headBlock !== null && (state.checkpoints[endpointKey(ep)] ?? -1) >= state.headBlock;
}

export function isComplete(state: TxState): boolean {
  return state.sinceBlock !== null && state.headBlock !== null && ENDPOINTS.every((ep) => endpointDone(state, ep));
}

/**
 * Reads one chunk for one endpoint, counts the transactions in it that the seen-store hasn't
 * recorded, and moves that endpoint's checkpoint. If the read throws, nothing changes.
 */
export async function advanceChunk(
  state: TxState,
  ep: Endpoint,
  reader: TxReader,
  seen: SeenStore,
  chunkBlocks: number,
): Promise<TxState> {
  if (state.headBlock === null) throw new Error("the head block is not known yet");
  const from = nextStart(state, ep);
  const to = Math.min(state.headBlock, from + chunkBlocks - 1);
  const rows = await reader.list(ep.action, ep.address, from, to);

  const found = new Map<string, number>();
  for (const r of rows) {
    if (!r.hash) continue;
    const ts = r.timeStamp * 1000;
    if (ts < TX_SINCE_MS || found.has(r.hash)) continue;
    found.set(r.hash, ts);
  }
  const fresh = await seen.addNew([...found].map(([hash, ts]) => ({ hash, week: weekKey(ts) })));

  const weeks = { ...state.weeks };
  for (const hash of fresh) {
    const k = weekKey(found.get(hash) as number);
    weeks[k] = (weeks[k] ?? 0) + 1;
  }
  return { ...state, weeks, checkpoints: { ...state.checkpoints, [endpointKey(ep)]: to } };
}

/** Transactions in [TX_SINCE, cutoffMs) over the blocks that cover it. Used for reconciliation. */
export async function countUntil(
  reader: TxReader,
  sinceBlock: number,
  cutoffMs: number,
  endBlock: number,
  addresses: readonly string[] = TX_ADDRESSES,
): Promise<number> {
  const found = await collectRange(reader, sinceBlock, endBlock, addresses);
  let n = 0;
  for (const ts of found.values()) if (ts >= TX_SINCE_MS && ts < cutoffMs) n++;
  return n;
}

export interface WeekPoint { week: string; start: number; count: number }

export interface TxSummary {
  since: number;
  goal: number;
  total: number;
  weeks: WeekPoint[];
  thisWeek: { week: string; count: number };
  lastWeek: { week: string; count: number };
  /** Percent change this week vs last; null when last week is zero. */
  changePct: number | null;
  progressPct: number;
}

/** Totals and week series from the stored counts, with empty weeks filled from the first week. */
export function summarize(state: TxState, nowMs: number): TxSummary {
  const firstWeek = weekStartMs(TX_SINCE_MS);
  const thisStart = weekStartMs(nowMs);
  const weeks: WeekPoint[] = [];
  for (let start = firstWeek; start <= thisStart; start += WEEK_MS) {
    const week = utcDay(start);
    weeks.push({ week, start, count: state.weeks[week] ?? 0 });
  }
  const total = Object.values(state.weeks).reduce((a, b) => a + b, 0);
  const thisCount = weeks[weeks.length - 1]?.count ?? 0;
  const lastCount = weeks[weeks.length - 2]?.count ?? 0;
  return {
    since: TX_SINCE_MS,
    goal: TX_GOAL,
    total,
    weeks,
    thisWeek: { week: weeks[weeks.length - 1]?.week ?? weekKey(nowMs), count: thisCount },
    lastWeek: { week: weeks[weeks.length - 2]?.week ?? weekKey(nowMs - WEEK_MS), count: lastCount },
    changePct: lastCount > 0 ? Math.round(((thisCount - lastCount) / lastCount) * 1000) / 10 : null,
    progressPct: Math.min(100, Math.round((total / TX_GOAL) * 1000) / 10),
  };
}
