/**
 * Bounty prizes paid from the prize wallet, read from Celo (server only). Read-only.
 *
 * Every G$ Transfer whose sender is PRIZE_WALLET counts as a prize, except transfers to a team
 * wallet (config/admins) or back to the prize wallet itself, which are funding moves, not prizes.
 *
 * The scan follows the bounty purchase scan (lib/bountyEligibilityChain): 5,000-block chunks
 * (forno's eth_getLogs limit), each read REPEATS times and merged by block and log index, because
 * public Celo RPCs sometimes return an empty list for a range that has logs; a missed log can
 * only undercount and is caught by the repeat, and no log is ever stored twice. Chunks are read
 * in order and the scan stops at the first one that fails, so `scannedTo` never skips a range.
 * Progress is kept in memory and in an optional ScanStore (Redis in production), so each request
 * only reads the blocks since the last one. The totals are complete only once the scan has
 * reached the chain head.
 */
import { getAddress, toEventSelector, type PublicClient } from "viem";
import { G_DOLLAR_ADDRESS } from "./constants";
import { ADMIN_WALLETS } from "../config/admins";
import { PRIZE_WALLET, PRIZE_WALLET_FROM_BLOCK } from "../config/prizePayouts";
import type { ScanStore } from "./bountyEligibilityChain";

const CHUNK = 5_000n;
const REPEATS = Math.max(1, Number(process.env.PRIZE_SCAN_REPEATS ?? 2));
const MAX_CHUNKS = Math.max(1, Number(process.env.PRIZE_SCAN_MAX_CHUNKS ?? 200));
const TIME_BUDGET_MS = Math.max(1_000, Number(process.env.PRIZE_SCAN_TIME_BUDGET_MS ?? 35_000));
const PARALLEL = 6;

export const TRANSFER_TOPIC = toEventSelector("event Transfer(address indexed from, address indexed to, uint256 value)");
const topicFor = (address: string) => `0x${address.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;

export interface PrizeLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string | null;
  logIndex: string | null;
  removed?: boolean;
}

export interface PrizeEntry { block: bigint; to: string; amount: bigint }

/** Recipients that are never counted as prize winners: the team wallets and the prize wallet. */
export function excludedRecipients(): Set<string> {
  return new Set([...ADMIN_WALLETS, PRIZE_WALLET].map((a) => a.toLowerCase()));
}

/**
 * Adds the prize transfers among `logs` to `seen`, keyed by block and log index. Anything that
 * is not a G$ Transfer from the prize wallet, is pending or removed, or goes to an excluded
 * recipient is ignored.
 */
export function addPrizeLogs(seen: Map<string, PrizeEntry>, logs: readonly PrizeLog[], excluded: Set<string> = excludedRecipients()) {
  const token = G_DOLLAR_ADDRESS.toLowerCase();
  const from = topicFor(PRIZE_WALLET);
  for (const log of logs) {
    if (log.removed || !log.blockNumber || !log.logIndex) continue;
    if (log.address.toLowerCase() !== token) continue;
    if (log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC || log.topics[1]?.toLowerCase() !== from || !log.topics[2]) continue;
    const to = `0x${log.topics[2].slice(-40)}`.toLowerCase();
    if (excluded.has(to)) continue;
    let amount: bigint;
    try { amount = BigInt(log.data); } catch { continue; }
    if (amount <= 0n) continue;
    const key = `${BigInt(log.blockNumber)}:${BigInt(log.logIndex)}`;
    if (!seen.has(key)) seen.set(key, { block: BigInt(log.blockNumber), to, amount });
  }
}

export interface PrizeTotals {
  totalWei: bigint;
  transfers: number;
  byWallet: Map<string, bigint>;
}

export function prizeTotals(seen: Map<string, PrizeEntry>): PrizeTotals {
  let totalWei = 0n;
  const byWallet = new Map<string, bigint>();
  seen.forEach((e) => {
    totalWei += e.amount;
    byWallet.set(e.to, (byWallet.get(e.to) ?? 0n) + e.amount);
  });
  return { totalWei, transfers: seen.size, byWallet };
}

interface ScanState { scannedTo: bigint; seen: Map<string, PrizeEntry> }
let memory: ScanState | null = null;

const storeKey = () => `prizes:scan:v1:${PRIZE_WALLET}:${PRIZE_WALLET_FROM_BLOCK}`;

/** Saved form: bigints as strings, entries as [key, block, to, amount]. */
interface SavedScan { v: 1; scannedTo: string; entries: [string, string, string, string][] }

function encodeScan(s: ScanState): string {
  const entries: SavedScan["entries"] = [];
  s.seen.forEach((e, k) => entries.push([k, e.block.toString(), e.to, e.amount.toString()]));
  return JSON.stringify({ v: 1, scannedTo: s.scannedTo.toString(), entries } satisfies SavedScan);
}

function decodeScan(raw: string | null): ScanState | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as SavedScan;
    if (d.v !== 1) return null;
    const seen = new Map<string, PrizeEntry>();
    for (const [k, block, to, amount] of d.entries) seen.set(k, { block: BigInt(block), to, amount: BigInt(amount) });
    return { scannedTo: BigInt(d.scannedTo), seen };
  } catch {
    return null;
  }
}

/** Union of two scans; each covers every block up to its own `scannedTo`. */
function mergeScans(a: ScanState, b: ScanState | null): ScanState {
  if (!b) return a;
  const seen = new Map(a.seen);
  b.seen.forEach((e, k) => { if (!seen.has(k)) seen.set(k, e); });
  return { scannedTo: a.scannedTo > b.scannedTo ? a.scannedTo : b.scannedTo, seen };
}

async function readChunk(client: PublicClient, from: bigint, to: bigint): Promise<PrizeLog[]> {
  return (await client.request({
    method: "eth_getLogs",
    params: [{
      address: getAddress(G_DOLLAR_ADDRESS),
      fromBlock: `0x${from.toString(16)}`,
      toBlock: `0x${to.toString(16)}`,
      topics: [TRANSFER_TOPIC, topicFor(PRIZE_WALLET)],
    }],
  } as never)) as PrizeLog[];
}

export interface PrizeScan extends PrizeTotals {
  /** True once every block up to the chain head has been read. */
  complete: boolean;
  scannedTo: bigint;
  head: bigint;
}

/** Prizes paid from the prize wallet, up to the chain head (or as far as this request got). */
export async function scanPrizes(client: PublicClient, store?: ScanStore): Promise<PrizeScan> {
  const started = Date.now();
  const head = await client.getBlockNumber();
  let s: ScanState = memory ?? { scannedTo: PRIZE_WALLET_FROM_BLOCK - 1n, seen: new Map() };
  if (store && s.scannedTo < head) {
    try { s = mergeScans(s, decodeScan(await store.load(storeKey()))); } catch { /* use memory */ }
  }
  memory = s;
  const before = s.scannedTo;
  const chunks: Array<[bigint, bigint]> = [];
  for (let from = s.scannedTo + 1n; from <= head && chunks.length < MAX_CHUNKS; from += CHUNK) {
    chunks.push([from, from + CHUNK - 1n > head ? head : from + CHUNK - 1n]);
  }
  for (let i = 0; i < chunks.length; i += PARALLEL) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    const batch = chunks.slice(i, i + PARALLEL);
    const results = await Promise.allSettled(
      batch.map(async ([from, to]) => (await Promise.all(Array.from({ length: REPEATS }, () => readChunk(client, from, to)))).flat())
    );
    let ok = true;
    for (let j = 0; j < batch.length; j++) {
      const r = results[j];
      if (r.status !== "fulfilled") { ok = false; break; }
      addPrizeLogs(s.seen, r.value);
      s.scannedTo = batch[j][1];
    }
    if (!ok) break;
  }
  if (store && s.scannedTo > before) {
    try {
      const latest = mergeScans(s, decodeScan(await store.load(storeKey())));
      await store.save(storeKey(), encodeScan(latest));
    } catch (err) {
      console.error("[prizeScan] saving scan progress failed:", (err as Error).message);
    }
  }
  return { ...prizeTotals(s.seen), complete: s.scannedTo >= head, scannedTo: s.scannedTo, head };
}

/** Test hook: forget scan progress. */
export function resetPrizeScan() {
  memory = null;
}
