/**
 * The block for a bounty instant (the first block at or after it), resolved once and kept. Order:
 *   1. a pinned block in the bounty config (no chain read at all);
 *   2. the process cache;
 *   3. Redis, where a resolved block is kept with no expiry (a block number never changes);
 *   4. a search from the head (blockResolver.firstBlockAtOrAfter), then saved to Redis.
 * A failed search isn't cached, so the next request tries again.
 */
import type { PublicClient } from "viem";
import { getRedis } from "../../app/api/_lib/redis";
import { firstBlockAtOrAfter } from "./blockResolver";
import { isPreviewReadOnlyError } from "./previewReadOnly";

export interface BoundaryStore {
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
}

/** Redis, with no expiry: a block number for a given instant is fixed forever. */
export const redisBoundaryStore: BoundaryStore = {
  async load(key) { const r = await getRedis(); return r ? await r.get(key) : null; },
  async save(key, value) {
    // A Preview never saves a boundary; the block is still found by scanning.
    try { const r = await getRedis(); if (r) await r.set(key, value); } catch (e) { if (!isPreviewReadOnlyError(e)) throw e; }
  },
};

export const boundaryKey = (ms: number) => `bounty:boundary:v1:${ms}`;

/** The pinned block for `time`, if the config pins that instant. */
export function pinnedBlockFor(pins: Record<string, number> | undefined, time: Date): bigint | undefined {
  if (!pins) return undefined;
  for (const [iso, block] of Object.entries(pins)) {
    if (Date.parse(iso) === time.getTime()) return BigInt(block);
  }
  return undefined;
}

const memo = new Map<number, Promise<bigint>>();

/** Test hook: forget the process cache. */
export function resetBoundaryCache() {
  memo.clear();
}

export async function boundaryBlock(
  client: PublicClient,
  time: Date,
  opts: { pins?: Record<string, number>; store?: BoundaryStore } = {},
): Promise<bigint> {
  const pinned = pinnedBlockFor(opts.pins, time);
  if (pinned !== undefined) return pinned;
  const ms = time.getTime();
  let p = memo.get(ms);
  if (!p) {
    p = resolve(client, time, ms, opts.store);
    p.catch(() => memo.delete(ms));
    memo.set(ms, p);
  }
  return p;
}

async function resolve(client: PublicClient, time: Date, ms: number, store?: BoundaryStore): Promise<bigint> {
  if (store) {
    try {
      const raw = await store.load(boundaryKey(ms));
      if (raw && /^\d+$/.test(raw)) return BigInt(raw);
    } catch (err) {
      console.error(`[boundaryBlock] reading ${time.toISOString()} from the store failed:`, (err as Error).message);
    }
  }
  const block = await firstBlockAtOrAfter(client, time);
  if (store) {
    try {
      await store.save(boundaryKey(ms), block.toString());
    } catch (err) {
      console.error(`[boundaryBlock] saving ${time.toISOString()} failed:`, (err as Error).message);
    }
  }
  return block;
}
