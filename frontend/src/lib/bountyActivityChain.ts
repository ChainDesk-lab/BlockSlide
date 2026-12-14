/**
 * On-chain reads for bounty categories (server only; read-only). Mirrors the purchase scan in
 * bountyEligibilityChain.ts: the window is read in 5,000-block chunks (forno's eth_getLogs limit), each
 * chunk REPEATS times and merged by block and log index, because public Celo RPCs sometimes return an
 * empty list for a range that has logs (a missed log can only undercount). Progress is kept in memory
 * and in an optional ScanStore (Redis in production), so each request continues where the last one
 * stopped, within MAX_CHUNKS chunks and TIME_BUDGET_MS. The result says whether the whole window has
 * been read.
 */
import { parseAbi, type PublicClient } from "viem";
import { GAME2048_ADDRESS } from "./constants";
import { firstBlockAtOrAfter } from "./blockResolver";
import { ACTIVITY_TOPICS, addActivityLogs, type ActivityEntry, type ActivityKind, type ActivityLog } from "./bountyActivity";
import type { ScanStore } from "./bountyEligibilityChain";

const CHUNK = 5_000n;
const REPEATS = Math.max(1, Number(process.env.BOUNTY_SCAN_REPEATS ?? 2));
const MAX_CHUNKS = Math.max(1, Number(process.env.BOUNTY_SCAN_MAX_CHUNKS ?? 200));
const TIME_BUDGET_MS = Math.max(1_000, Number(process.env.BOUNTY_SCAN_TIME_BUDGET_MS ?? 35_000));
const PARALLEL = 6;

interface ScanState { fromBlock: bigint; scannedTo: bigint; seen: Map<string, ActivityEntry> }
const scans = new Map<string, ScanState>();

const KIND_CODE: Record<ActivityKind, number> = { score: 0, xp: 1, purchase: 2 };
const CODE_KIND: ActivityKind[] = ["score", "xp", "purchase"];
/** Saved form: entries as [key, block, player, kind, amount, tx]. */
interface Saved { v: 1; fromBlock: string; scannedTo: string; entries: [string, string, string, number, string, string][] }
/**
 * The stored scan's key. v2 (12 Dec 2026): the v1 saves were written by a scan that could stop early or
 * read a partial window without saying so, and the daily leaderboard showed only day 1. A new key means
 * the next read rebuilds the whole window from the chain instead of resuming a saved one. v1 entries
 * are left in Redis, unread.
 */
export const STORE_VERSION = "v2";
export const storeKey = (bountyId: string, fromBlock: bigint) => `bounty:activity-scan:${STORE_VERSION}:${bountyId}:${fromBlock}`;

export function encodeActivity(s: ScanState): string {
  const entries: Saved["entries"] = [];
  s.seen.forEach((e, k) => entries.push([k, e.block.toString(), e.player, KIND_CODE[e.kind], e.amount.toString(), e.tx]));
  return JSON.stringify({ v: 1, fromBlock: s.fromBlock.toString(), scannedTo: s.scannedTo.toString(), entries } satisfies Saved);
}

export function decodeActivity(raw: string | null, fromBlock: bigint): ScanState | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Saved;
    if (d.v !== 1 || BigInt(d.fromBlock) !== fromBlock) return null;
    const seen = new Map<string, ActivityEntry>();
    for (const [k, block, player, kind, amount, tx] of d.entries) {
      seen.set(k, { block: BigInt(block), player, kind: CODE_KIND[kind] ?? "score", amount: BigInt(amount), tx });
    }
    return { fromBlock, scannedTo: BigInt(d.scannedTo), seen };
  } catch {
    return null;
  }
}

function merge(a: ScanState, b: ScanState | null): ScanState {
  if (!b) return a;
  const seen = new Map(a.seen);
  b.seen.forEach((e, k) => { if (!seen.has(k)) seen.set(k, e); });
  return { fromBlock: a.fromBlock, scannedTo: a.scannedTo > b.scannedTo ? a.scannedTo : b.scannedTo, seen };
}

async function readChunk(client: PublicClient, from: bigint, to: bigint): Promise<ActivityLog[]> {
  return (await client.request({
    method: "eth_getLogs",
    params: [{ address: GAME2048_ADDRESS, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`, topics: [ACTIVITY_TOPICS] }],
  })) as ActivityLog[];
}

export interface ActivityScan {
  entries: ActivityEntry[];
  /** True once every block from fromBlock to toBlock has been read. */
  complete: boolean;
  scannedTo: bigint;
}

/** Game activity inside [fromBlock, toBlock] (inclusive). While live, toBlock is the head and later calls continue. */
export async function bountyActivity(client: PublicClient, bountyId: string, fromBlock: bigint, toBlock: bigint, store?: ScanStore): Promise<ActivityScan> {
  const started = Date.now();
  const key = storeKey(bountyId, fromBlock);
  let s = scans.get(bountyId);
  if (!s || s.fromBlock !== fromBlock) s = { fromBlock, scannedTo: fromBlock - 1n, seen: new Map() };
  if (store && s.scannedTo < toBlock) {
    // A failed read must not fall back to this instance's memory alone: that copy can be behind the saved
    // progress (another instance keeps it), and counts from it would be served as current. Fail the request.
    s = merge(s, decodeActivity(await store.load(key), fromBlock));
  }
  scans.set(bountyId, s);
  const before = s.scannedTo;
  const chunks: Array<[bigint, bigint]> = [];
  for (let from = s.scannedTo + 1n; from <= toBlock && chunks.length < MAX_CHUNKS; from += CHUNK) {
    chunks.push([from, from + CHUNK - 1n > toBlock ? toBlock : from + CHUNK - 1n]);
  }
  for (let i = 0; i < chunks.length; i += PARALLEL) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    const batch = chunks.slice(i, i + PARALLEL);
    const results = await Promise.allSettled(
      batch.map(async ([from, to]) => (await Promise.all(Array.from({ length: REPEATS }, () => readChunk(client, from, to)))).flat()),
    );
    let ok = true;
    for (let j = 0; j < batch.length; j++) {
      const r = results[j];
      if (r.status !== "fulfilled") { ok = false; break; }
      addActivityLogs(s.seen, r.value, GAME2048_ADDRESS, s.fromBlock, batch[j][1]);
      s.scannedTo = batch[j][1];
    }
    if (!ok) break;
  }
  if (store && s.scannedTo > before) {
    try {
      const latest = merge(s, decodeActivity(await store.load(key), fromBlock));
      await store.save(key, encodeActivity(latest));
    } catch (err) {
      console.error(`[bountyActivity] ${bountyId}: saving scan progress failed:`, (err as Error).message);
    }
  }
  const entries = [...s.seen.values()].filter((e) => e.block >= fromBlock && e.block <= toBlock);
  return { entries, complete: s.scannedTo >= toBlock, scannedTo: s.scannedTo };
}

// ── Day boundaries as blocks ─────────────────────────────────────────────

const boundaryCache = new Map<number, Promise<bigint>>();

/**
 * The first block at or after each instant in `starts` (ms); null for an instant still in the future
 * (at `now`). Resolved blocks are cached for the process; a failed lookup isn't, so it's retried.
 */
export async function boundaryBlocks(client: PublicClient, starts: readonly number[], now = Date.now()): Promise<(bigint | null)[]> {
  return Promise.all(starts.map((t) => {
    if (t > now) return null;
    let p = boundaryCache.get(t);
    if (!p) {
      p = firstBlockAtOrAfter(client, new Date(t));
      p.catch(() => boundaryCache.delete(t));
      boundaryCache.set(t, p);
    }
    return p;
  }));
}

// ── Usernames ────────────────────────────────────────────────────────────

const USERNAME_ABI = parseAbi(["function usernames(address) view returns (string)"]);
const nameCache = new Map<string, { at: number; name: string | null }>();
const NAME_TTL_MS = 10 * 60_000;

/** On-chain usernames (null for none or unread), through Multicall3 in batches of 100. */
export async function usernamesOf(client: PublicClient, wallets: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const now = Date.now();
  const todo: string[] = [];
  for (const w of wallets) {
    const hit = nameCache.get(w);
    if (hit && now - hit.at < NAME_TTL_MS) out.set(w, hit.name);
    else todo.push(w);
  }
  for (let i = 0; i < todo.length; i += 100) {
    const part = todo.slice(i, i + 100);
    try {
      const res = await client.multicall({
        allowFailure: true,
        contracts: part.map((w) => ({ address: GAME2048_ADDRESS, abi: USERNAME_ABI, functionName: "usernames" as const, args: [w as `0x${string}`] })),
      });
      res.forEach((r, k) => {
        const name = r.status === "success" && typeof r.result === "string" && r.result.trim() ? r.result.trim() : null;
        out.set(part[k], name);
        if (r.status === "success") nameCache.set(part[k], { at: now, name });
      });
    } catch {
      for (const w of part) out.set(w, null);
    }
  }
  return out;
}

/** Test hook. */
export function resetActivityCaches() {
  scans.clear();
  boundaryCache.clear();
  nameCache.clear();
}
