/**
 * Counting for the onchain transaction panel. Pure except for the reader it is given.
 *
 * A transaction counts once, under its hash, if any registered address is its sender or recipient
 * in a normal transaction, an internal transaction or a token transfer. Block ranges are disjoint
 * between refreshes, and each transaction sits in exactly one block, so weekly counts can be added
 * across chunks without re-reading earlier ones.
 */
import { ExplorerError, TX_ACTIONS, type TxAction, type TxRow } from "./etherscan";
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

export interface TxState {
  version: 1;
  /** First block at or after TX_SINCE. Null until resolved. */
  sinceBlock: number | null;
  /** Last block whose transactions are fully counted. */
  checkpointBlock: number | null;
  /** Week label -> count of transactions in that week. */
  weeks: Record<string, number>;
  /** Head block seen at the last refresh. */
  headBlock: number | null;
  updatedAt: number | null;
  error: { code: string; message: string; at: number } | null;
}

export function emptyTxState(): TxState {
  return { version: 1, sinceBlock: null, checkpointBlock: null, weeks: {}, headBlock: null, updatedAt: null, error: null };
}

/** Counts the blocks after the checkpoint, up to `head`, in chunks, within a time budget. */
export async function advance(
  state: TxState,
  reader: TxReader,
  opts: { head: number; chunkBlocks: number; budgetMs: number; now: () => number },
): Promise<TxState> {
  if (state.sinceBlock === null) throw new ExplorerError("unavailable", "The start block is not known yet.");
  const deadline = opts.now() + opts.budgetMs;
  const next: TxState = { ...state, weeks: { ...state.weeks }, headBlock: opts.head, error: null };
  let from = (next.checkpointBlock ?? state.sinceBlock - 1) + 1;
  while (from <= opts.head && opts.now() < deadline) {
    const to = Math.min(opts.head, from + opts.chunkBlocks - 1);
    const found = await collectRange(reader, from, to);
    for (const ts of found.values()) {
      if (ts < TX_SINCE_MS) continue;
      const k = weekKey(ts);
      next.weeks[k] = (next.weeks[k] ?? 0) + 1;
    }
    next.checkpointBlock = to;
    from = to + 1;
  }
  next.updatedAt = opts.now();
  return next;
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
    const week = new Date(start).toISOString().slice(0, 10);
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
