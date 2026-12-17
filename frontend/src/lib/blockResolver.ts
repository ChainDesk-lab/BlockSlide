import type { PublicClient } from "viem";

interface BlockCache {
  [timestamp: string]: bigint; // ISO timestamp -> block number
}

const blockCache: BlockCache = {};

/**
 * Resolve the block number whose timestamp is closest to the target time.
 * Uses binary search with viem's getBlock. Results are cached in memory.
 */
export async function resolveBlockByTime(
  publicClient: PublicClient,
  targetTime: Date
): Promise<bigint> {
  const isoTime = targetTime.toISOString();

  // Check cache first
  if (blockCache[isoTime]) {
    return blockCache[isoTime];
  }

  const targetTimestamp = Math.floor(targetTime.getTime() / 1000); // Unix timestamp in seconds

  // Binary search bounds: current block and a historical guess
  // Start with a large upper bound (millions of blocks back)
  let left = 0n;
  let right = 100_000_000n; // ~3 years of blocks on Celo (~5s blocks)

  // Find a valid upper bound first (binary search on the right side)
  while (left < right) {
    const mid = (left + right) / 2n;
    try {
      const block = await publicClient.getBlock({ blockNumber: mid });
      if (block.timestamp < BigInt(targetTimestamp)) {
        left = mid + 1n;
      } else {
        right = mid;
      }
    } catch {
      // Block doesn't exist yet, search lower
      right = mid;
    }
  }

  // left is now the closest block >= target time
  // Check if left or left-1 is closer to target
  let resultBlock = left;
  try {
    const blockAtLeft = await publicClient.getBlock({ blockNumber: left });
    if (left > 0n) {
      const blockAtLeftMinus1 = await publicClient.getBlock({ blockNumber: left - 1n });
      const diffLeft = Math.abs(Number(blockAtLeft.timestamp) - targetTimestamp);
      const diffLeftMinus1 = Math.abs(Number(blockAtLeftMinus1.timestamp) - targetTimestamp);
      if (diffLeftMinus1 < diffLeft) {
        resultBlock = left - 1n;
      }
    }
  } catch {
    // Use left as-is
  }

  blockCache[isoTime] = resultBlock;
  return resultBlock;
}

const firstBlockCache = new Map<string, bigint>();

/**
 * The first block whose timestamp is at or after `time`: exact, not the nearest block (compare
 * resolveBlockByTime above, which the original bounties keep using). A window that starts
 * inclusive and ends exclusive, [start, end), covers the blocks from firstBlockAtOrAfter(start)
 * to firstBlockAtOrAfter(end) - 1. Block timestamps are whole seconds, so a time with
 * milliseconds rounds up. Throws if the chain hasn't reached `time` yet. Cached in memory.
 */
export async function firstBlockAtOrAfter(publicClient: PublicClient, time: Date): Promise<bigint> {
  const key = time.toISOString();
  const hit = firstBlockCache.get(key);
  if (hit !== undefined) return hit;
  const target = BigInt(Math.ceil(time.getTime() / 1000));
  const head = await publicClient.getBlock();
  if (head.number === null || head.timestamp < target) throw new Error(`the chain hasn't reached ${key} yet`);
  const lo = await searchFirstBlock(publicClient, { number: head.number, timestamp: head.timestamp }, target);
  firstBlockCache.set(key, lo);
  return lo;
}

/** Probes before the search gives up on interpolation and bisects the remaining range. */
const MAX_GUESS_STEPS = 40;

/**
 * The first block whose timestamp is at or after `target` (seconds), searched from `head` (a block at or after
 * the target). Celo blocks are about one second apart, so the first probe is the head minus the seconds left;
 * each later probe interpolates between the nearest known blocks on either side. A cold lookup takes a handful
 * of reads instead of one per halving (about 27 for Celo's chain). Exact: it stops only when the two blocks
 * around the target are adjacent. If the guesses stop converging it bisects, so the answer is still exact.
 */
export async function searchFirstBlock(
  client: Pick<PublicClient, "getBlock">,
  head: { number: bigint; timestamp: bigint },
  target: bigint,
): Promise<bigint> {
  let hi = head.number; // timestamp >= target
  let hiTs = head.timestamp;
  let lo: bigint | null = null; // timestamp < target, once known
  let loTs = 0n;
  let guess = hi - (hiTs - target); // about one-second blocks
  for (let step = 0; step < MAX_GUESS_STEPS; step++) {
    if (lo !== null && hi - lo <= 1n) return hi;
    if (lo === null && hi <= 0n) return 0n;
    let probe: bigint;
    if (lo === null) probe = guess < 0n ? 0n : guess >= hi ? hi - 1n : guess;
    else probe = guess <= lo ? lo + 1n : guess >= hi ? hi - 1n : guess;
    const block = await client.getBlock({ blockNumber: probe });
    if (block.timestamp >= target) {
      hi = probe;
      hiTs = block.timestamp;
    } else {
      lo = probe;
      loTs = block.timestamp;
    }
    if (lo !== null && hiTs > loTs) {
      guess = lo + ((target - loTs) * (hi - lo)) / (hiTs - loTs); // interpolate between the two known blocks
    } else if (lo !== null) {
      guess = (lo + hi) / 2n;
    } else {
      guess = hi - (hiTs - target > 1n ? hiTs - target : 1n); // no lower bound yet: step back by the seconds left
    }
  }
  // Fallback: bisect between what is known. Exact, just slower.
  let a = lo === null ? 0n : lo + 1n;
  let b = hi;
  while (a < b) {
    const mid = (a + b) / 2n;
    const block = await client.getBlock({ blockNumber: mid });
    if (block.timestamp < target) a = mid + 1n;
    else b = mid;
  }
  return a;
}

/**
 * Clear the in-memory block caches (useful for testing).
 */
export function clearBlockCache() {
  Object.keys(blockCache).forEach((key) => delete blockCache[key]);
  firstBlockCache.clear();
}
