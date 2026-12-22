/**
 * Reads ledger events from Celo, forward from the stored checkpoint (server only).
 *
 * Same method as the stats scan (lib/stats/scan.ts) and the prize scan (lib/prizeScan.ts):
 * - 5,000-block chunks (forno's eth_getLogs limit);
 * - each chunk read REPEATS times across the configured RPCs and merged by block and log index,
 *   because public Celo RPCs sometimes answer a range that has logs with an empty list (they never
 *   invent a log, so the union only ever fills gaps);
 * - chunks are applied in block order and the scan stops at the first chunk it couldn't read or
 *   price, so the checkpoint never skips a range.
 *
 * Two log sources per chunk: the game contract's reward and purchase events, and G$ Transfers out of
 * the prize Safe (only from the Safe's first block on).
 *
 * Purchases from before the V6 upgrade carry no price. Their price is the contract's own
 * (shieldPrice / boost2xPrice / boost5xPrice) read at the event's block with eth_call.
 */
import { createPublicClient, http, parseAbi, type PublicClient } from "viem";
import { celo } from "viem/chains";
import { GAME_ADDRESS, GAME_TOPICS, GDOLLAR_ADDRESS, NEW_KINDS_FROM_BLOCK, NEW_KIND_TOPICS, PRIZE_FROM_BLOCK, PRIZE_WALLET, TOPICS, addressTopic } from "./config";
import { addChainLogs, applyRange, legacyPurchases, type ChainLog, type LedgerState, type PriceGetter } from "./state";
import { excludedRecipients } from "../prizeScan";

export const CHUNK = 5_000;

export interface ScanOptions {
  clients: PublicClient[];
  /** Reads per chunk, merged. */
  repeats: number;
  /** Chunks read at once. */
  parallel: number;
  maxChunks: number;
  /** Stop starting new batches after this time (ms since epoch). */
  deadline: number;
}

const env = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

let defaultClients: PublicClient[] | null = null;
export function rpcClients(): PublicClient[] {
  if (defaultClients) return defaultClients;
  const urls = (process.env.CELO_RPC_URLS ?? "https://forno.celo.org").split(",").map((s) => s.trim()).filter(Boolean);
  // cache: "no-store": Next's patched fetch would otherwise serve JSON-RPC answers from its cache
  // (see lib/stats/scan.ts).
  defaultClients = urls.map((url) => createPublicClient({ chain: celo, transport: http(url, { timeout: 15_000, fetchOptions: { cache: "no-store" } }) }) as PublicClient);
  return defaultClients;
}

export function defaultScanOptions(budgetMs: number, maxChunks?: number): ScanOptions {
  return {
    clients: rpcClients(),
    repeats: env("LEDGER_SCAN_REPEATS", 3),
    parallel: env("LEDGER_SCAN_PARALLEL", 4),
    maxChunks: maxChunks ?? env("LEDGER_MAX_CHUNKS", 400),
    deadline: Date.now() + budgetMs,
  };
}

/** Highest head among a few reads: a lagging node in the pool can only be outvoted (lib/stats/scan.ts). */
export async function headBlock(clients: PublicClient[]): Promise<number> {
  const reads = await Promise.all(Array.from({ length: Math.max(3, clients.length) }, async (_, i) => {
    try { return Number(await clients[i % clients.length].getBlockNumber({ cacheTime: 0 })); } catch { return 0; }
  }));
  const head = Math.max(...reads);
  if (head === 0) throw new Error("could not read the chain head from any RPC");
  return head;
}

export interface RawLog { address: string; topics: string[]; data: string; blockNumber: string | null; logIndex: string | null; transactionHash: string | null; removed?: boolean }

const hex = (n: number) => `0x${n.toString(16)}`;

/** eth_getLogs through client.request: viem's getLogs ignores a raw `topics` filter. */
export async function getLogs(client: PublicClient, filter: { address: string; topics: unknown[] }, from: number, to: number): Promise<RawLog[]> {
  return (await client.request({ method: "eth_getLogs", params: [{ ...filter, fromBlock: hex(from), toBlock: hex(to) }] } as never)) as RawLog[];
}

const GAME_FILTER = { address: GAME_ADDRESS, topics: [GAME_TOPICS] };
const PRIZE_FILTER = { address: GDOLLAR_ADDRESS, topics: [TOPICS.transfer, addressTopic(PRIZE_WALLET)] };

const NEW_KIND_FILTER = { address: GAME_ADDRESS, topics: [NEW_KIND_TOPICS] };

/** One chunk, read `repeats` times per source and merged; null if a source never answered. */
export async function readChunk(opts: Pick<ScanOptions, "clients" | "repeats">, from: number, to: number, only?: "new"): Promise<ChainLog[] | null> {
  const sources = only === "new" ? [NEW_KIND_FILTER] : to >= PRIZE_FROM_BLOCK ? [GAME_FILTER, PRIZE_FILTER] : [GAME_FILTER];
  const seen = new Map<string, ChainLog>();
  for (const filter of sources) {
    let answered = false;
    const reads = await Promise.allSettled(Array.from({ length: opts.repeats }, async (_, rep) => {
      // Up to 3 attempts per read, rotating through the RPCs.
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await getLogs(opts.clients[(rep + attempt) % opts.clients.length], filter, from, to);
        } catch {
          await new Promise((r) => setTimeout(r, 200 * 2 ** attempt));
        }
      }
      throw new Error("read failed");
    }));
    for (const r of reads) {
      if (r.status !== "fulfilled") continue;
      answered = true;
      for (const l of r.value) {
        if (l.removed || l.blockNumber === null || l.logIndex === null) continue;
        const log: ChainLog = {
          address: l.address, topics: l.topics, data: l.data,
          blockNumber: Number(BigInt(l.blockNumber)), logIndex: Number(BigInt(l.logIndex)), transactionHash: l.transactionHash,
        };
        seen.set(`${log.blockNumber}:${log.logIndex}`, log);
      }
    }
    if (!answered) return null;
  }
  return [...seen.values()].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
}

const PRICE_ABI = parseAbi([
  "function shieldPrice() view returns (uint256)",
  "function boost2xPrice() view returns (uint256)",
  "function boost5xPrice() view returns (uint256)",
]);

/**
 * The contract's price at `block`, from the first RPC that can read that block's state; null if none
 * can. Zero is a real price: early in the contract's life the shop prices were 0 and purchases moved
 * 0 G$ (e.g. block 71,431,456). A node without the old state errors rather than answering 0.
 */
export async function contractPriceAt(clients: PublicClient[], getter: PriceGetter, block: number): Promise<bigint | null> {
  for (const client of clients) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await client.readContract({ address: GAME_ADDRESS, abi: PRICE_ABI, functionName: getter, blockNumber: BigInt(block) });
      } catch { /* try again, then the next RPC */ }
    }
  }
  return null;
}

/** Prices for the legacy purchases among `logs`; null if any can't be read. */
async function legacyPrices(state: LedgerState, logs: ChainLog[], clients: PublicClient[], excluded: ReadonlySet<string>): Promise<Map<string, bigint> | null> {
  const prices = new Map<string, bigint>();
  for (const p of legacyPurchases(state, logs, excluded)) {
    const price = await contractPriceAt(clients, p.getter, p.block);
    if (price === null) return null;
    prices.set(p.key, price);
  }
  return prices;
}

export interface ScanResult { chunks: number; added: number; scannedTo: number; caughtUp: boolean; stoppedBy: "head" | "budget" | "rpc" | "price" }

/** Advances `state` toward `head`. The caller saves. */
export async function scanForward(state: LedgerState, head: number, opts: ScanOptions): Promise<ScanResult> {
  const excluded = excludedRecipients();
  let chunks = 0, added = 0;
  let stoppedBy: ScanResult["stoppedBy"] = "head";
  outer: while (state.checkpointBlock < head) {
    if (chunks >= opts.maxChunks || Date.now() > opts.deadline) { stoppedBy = "budget"; break; }
    const batch: Array<[number, number]> = [];
    for (let from = state.checkpointBlock + 1; from <= head && batch.length < Math.min(opts.parallel, opts.maxChunks - chunks); from += CHUNK) {
      batch.push([from, Math.min(from + CHUNK - 1, head)]);
    }
    const results = await Promise.all(batch.map(([from, to]) => readChunk(opts, from, to)));
    for (let i = 0; i < batch.length; i++) {
      const logs = results[i];
      if (logs === null) { stoppedBy = "rpc"; break outer; }
      const prices = await legacyPrices(state, logs, opts.clients, excluded);
      if (prices === null) { stoppedBy = "price"; break outer; }
      added += applyRange(state, logs, batch[i][1], excluded, prices);
      chunks += 1;
    }
  }
  return { chunks, added, scannedTo: state.checkpointBlock, caughtUp: state.checkpointBlock >= head, stoppedBy };
}

/**
 * Re-reads up to `maxChunks` chunks of already-scanned history, from the sweep cursor, adding any
 * event a previous read missed. Only ever adds entries with new keys; never moves the checkpoint.
 */
export async function sweep(state: LedgerState, opts: ScanOptions): Promise<{ chunks: number; added: number }> {
  const excluded = excludedRecipients();
  const s = (state.sweep ??= { cursor: state.genesisBlock, passes: 0 });
  let chunks = 0, added = 0;
  while (chunks < opts.maxChunks && Date.now() <= opts.deadline) {
    if (s.cursor > state.checkpointBlock) { s.cursor = state.genesisBlock; s.passes += 1; }
    const from = s.cursor, to = Math.min(from + CHUNK - 1, state.checkpointBlock);
    const logs = await readChunk(opts, from, to);
    if (logs === null) break;
    const prices = await legacyPrices(state, logs, opts.clients, excluded);
    if (prices === null) break;
    const before = Object.keys(state.entries).length;
    applyRange(state, logs, -1, excluded, prices); // -1: the checkpoint never moves here
    added += Object.keys(state.entries).length - before;
    s.cursor = to + 1;
    chunks += 1;
  }
  return { chunks, added };
}

/**
 * Backfills the events added after the first scan (NEW_KIND_TOPICS: UBI contributions, daily rewards) from
 * NEW_KINDS_FROM_BLOCK up to the checkpoint, `maxChunks` chunks at a time. Same reads as the forward scan
 * (repeats, merged). Entries are keyed, so a range read twice adds nothing; the checkpoint never moves here.
 * Stops at the first chunk it can't read, so the cursor never skips a range.
 */
export async function backfillNewKinds(state: LedgerState, opts: ScanOptions): Promise<{ chunks: number; added: number; done: boolean }> {
  const excluded = excludedRecipients();
  const nk = (state.newKinds ??= { cursor: NEW_KINDS_FROM_BLOCK });
  let chunks = 0, added = 0;
  while (nk.cursor <= state.checkpointBlock && chunks < opts.maxChunks && Date.now() <= opts.deadline) {
    const from = nk.cursor;
    const to = Math.min(from + CHUNK - 1, state.checkpointBlock);
    const logs = await readChunk(opts, from, to, "new");
    if (logs === null) break;
    added += addChainLogs(state, logs, excluded);
    nk.cursor = to + 1;
    chunks += 1;
  }
  return { chunks, added, done: nk.cursor > state.checkpointBlock };
}
