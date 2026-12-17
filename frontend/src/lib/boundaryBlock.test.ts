import { describe, expect, it } from "vitest";
import { boundaryBlock, boundaryKey, pinnedBlockFor, resetBoundaryCache, type BoundaryStore } from "./boundaryBlock";

// Deterministic chain (see blockSearch.test.ts): block n's timestamp is T0 + n + floor(n / 1000).
const T0 = 1_780_000_000n;
const HEAD = 85_644_840n;
const tsOf = (n: bigint) => T0 + n + n / 1000n;

function chain() {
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

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const saved: [string, string][] = [];
  const store: BoundaryStore = {
    async load(key) { return data.get(key) ?? null; },
    async save(key, value) { data.set(key, value); saved.push([key, value]); },
  };
  return { store, saved };
}

// Unique instants per test: the process cache lives across tests in one file.
const at = (sec: number) => new Date((Number(T0) + sec) * 1000);

describe("pinned blocks", () => {
  it("looks a pinned instant up by its time, whatever the ISO spelling", () => {
    const pins = { "2026-12-11T11:00:00Z": 85086042, "2026-12-12T11:00:00.000Z": 85172442 };
    expect(pinnedBlockFor(pins, new Date("2026-12-11T11:00:00Z"))).toBe(85086042n);
    expect(pinnedBlockFor(pins, new Date("2026-12-12T11:00:00Z"))).toBe(85172442n);
    expect(pinnedBlockFor(pins, new Date("2026-12-13T11:00:00Z"))).toBeUndefined();
    expect(pinnedBlockFor(undefined, new Date("2026-12-11T11:00:00Z"))).toBeUndefined();
  });

  it("a pinned block is used with no chain read at all", async () => {
    const client = chain();
    const pins = { "2026-12-16T11:00:00Z": 85518042 };
    const got = await boundaryBlock(client as never, new Date("2026-12-16T11:00:00Z"), { pins });
    expect(got).toBe(85518042n);
    expect(client.reads).toBe(0);
  });
});

describe("boundary blocks: store, then search", () => {
  it("reads a resolved block from the store without searching", async () => {
    const time = at(1_000_001);
    const client = chain();
    const { store, saved } = memoryStore({ [boundaryKey(time.getTime())]: "85000123" });
    const got = await boundaryBlock(client as never, time, { store });
    expect(got).toBe(85000123n);
    expect(client.reads).toBe(0);
    expect(saved).toEqual([]);
  });

  it("searches on a store miss, then saves the block with no expiry (a plain set)", async () => {
    resetBoundaryCache();
    const time = at(2_000_003);
    const client = chain();
    const { store, saved } = memoryStore();
    const got = await boundaryBlock(client as never, time, { store });
    const expected = (() => { let a = 0n, b = HEAD; while (a < b) { const m = (a + b) / 2n; if (tsOf(m) < BigInt(Math.ceil(time.getTime() / 1000))) a = m + 1n; else b = m; } return a; })();
    expect(got).toBe(expected);
    expect(saved).toEqual([[boundaryKey(time.getTime()), expected.toString()]]);
    expect(client.reads).toBeGreaterThan(0);
    expect(client.reads).toBeLessThan(15);
  });

  it("still searches when the store can't be read, and doesn't fail the request", async () => {
    resetBoundaryCache();
    const time = at(3_000_005);
    const client = chain();
    const store: BoundaryStore = {
      async load() { throw new Error("redis down"); },
      async save() { throw new Error("redis down"); },
    };
    const got = await boundaryBlock(client as never, time, { store });
    expect(got > 0n).toBe(true);
    expect(tsOf(got) >= BigInt(Math.ceil(time.getTime() / 1000))).toBe(true);
  });

  it("ignores a stored value that isn't a block number", async () => {
    resetBoundaryCache();
    const time = at(4_000_007);
    const client = chain();
    const { store } = memoryStore({ [boundaryKey(time.getTime())]: "not-a-number" });
    const got = await boundaryBlock(client as never, time, { store });
    expect(got > 0n).toBe(true);
    expect(client.reads).toBeGreaterThan(0);
  });
});
