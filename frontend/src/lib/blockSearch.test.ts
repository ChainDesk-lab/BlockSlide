import { describe, expect, it } from "vitest";
import { searchFirstBlock } from "./blockResolver";

// A deterministic, non-decreasing chain shaped like Celo's: about one second per block, a little slower over
// time. Block n's timestamp is T0 + n + floor(n / 1000). The head is around block 85.6 million, as in Dec 2026.
const T0 = 1_780_000_000n;
const HEAD = 85_644_840n;
const tsOf = (n: bigint) => T0 + n + n / 1000n;

// Reference answer: the first block whose timestamp is >= target, by plain bisection over the same function.
function reference(target: bigint): bigint {
  let a = 0n, b = HEAD;
  while (a < b) {
    const mid = (a + b) / 2n;
    if (tsOf(mid) < target) a = mid + 1n;
    else b = mid;
  }
  return a;
}

function chainClient() {
  let reads = 0;
  return {
    get reads() { return reads; },
    async getBlock(args?: { blockNumber?: bigint }) {
      reads++;
      const n = args?.blockNumber ?? HEAD;
      return { number: n, timestamp: tsOf(n) };
    },
  };
}

describe("searchFirstBlock", () => {
  it("finds the same block as a full bisection, for targets across the whole chain", async () => {
    const targets = [
      T0 + 1n,
      tsOf(10n),
      tsOf(1_000n) + 1n,
      tsOf(85_086_042n),
      tsOf(85_086_041n) + 1n,
      tsOf(85_518_042n),
      tsOf(85_518_041n),
      tsOf(85_000_000n) - 3n,
      tsOf(HEAD) - 1n,
      tsOf(HEAD),
    ];
    for (const target of targets) {
      const got = await searchFirstBlock(chainClient() as never, { number: HEAD, timestamp: tsOf(HEAD) }, target);
      expect(got).toBe(reference(target));
      expect(tsOf(got) >= target).toBe(true);
      if (got > 0n) expect(tsOf(got - 1n) < target).toBe(true);
    }
  });

  it("answers in a handful of reads, not one per halving", async () => {
    for (const block of [85_086_042n, 85_518_042n, 85_300_000n, 85_600_123n]) {
      const client = chainClient();
      const got = await searchFirstBlock(client as never, { number: HEAD, timestamp: tsOf(HEAD) }, tsOf(block));
      expect(got).toBe(reference(tsOf(block)));
      expect(client.reads).toBeLessThanOrEqual(12);
    }
  });

  it("returns block 0 for a target at or before the genesis timestamp", async () => {
    const got = await searchFirstBlock(chainClient() as never, { number: HEAD, timestamp: tsOf(HEAD) }, T0 - 5n);
    expect(got).toBe(0n);
  });

  it("is exact even when the chain is slower than the one-second guess", async () => {
    // Blocks every 12 seconds: the one-second guess overshoots badly, and interpolation must still land exactly.
    const slow = (n: bigint) => T0 + n * 12n;
    let reads = 0;
    const client = {
      async getBlock(args?: { blockNumber?: bigint }) {
        reads++;
        const n = args?.blockNumber ?? 7_000_000n;
        return { number: n, timestamp: slow(n) };
      },
    };
    const target = slow(3_456_789n) - 4n;
    const got = await searchFirstBlock(client as never, { number: 7_000_000n, timestamp: slow(7_000_000n) }, target);
    expect(got).toBe(3_456_789n);
    expect(reads).toBeLessThan(40);
  });
});
