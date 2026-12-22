import { describe, expect, it } from "vitest";
import type { TxRedis } from "./refresh";
import { EtherscanClient, classifyError, type TxRow, type TxAction } from "./etherscan";
import { advance, collectRange, countUntil, emptyTxState, summarize, weekKey, weekStartMs, type TxReader, type TxState } from "./engine";
import { TX_CHAIN_ID, TX_SINCE_MS, TX_ADDRESSES } from "./config";
import { TX_LOCK_KEY, TX_STATE_KEY, refreshTxState, isStale, parseTxState } from "./refresh";

const sec = (iso: string) => Date.parse(iso) / 1000;

function row(hash: string, ts: string, block = 1): TxRow {
  return { hash, from: "0x", to: "0x", blockNumber: block, timeStamp: sec(ts) };
}

/** A reader that serves rows by action and address, for every block range. */
function readerOf(rows: Partial<Record<string, TxRow[]>>): TxReader {
  return {
    async list(action: TxAction, address: string, from: number, to: number) {
      return (rows[`${action}:${address}`] ?? []).filter((r) => r.blockNumber >= from && r.blockNumber <= to);
    },
  };
}

describe("week boundaries (Sunday to Saturday, UTC)", () => {
  it("1 Nov 2026 is a Sunday and starts week one", () => {
    expect(new Date(TX_SINCE_MS).getUTCDay()).toBe(0);
    expect(weekKey(TX_SINCE_MS)).toBe("2026-11-01");
  });
  it("Saturday 23:59:59 UTC is still the same week; Sunday 00:00 starts the next", () => {
    expect(weekKey(Date.parse("2026-11-07T23:59:59Z"))).toBe("2026-11-01");
    expect(weekKey(Date.parse("2026-11-08T00:00:00Z"))).toBe("2026-11-08");
  });
  it("weekStartMs is midnight UTC", () => {
    expect(weekStartMs(Date.parse("2026-12-22T15:00:00Z"))).toBe(Date.parse("2026-12-20T00:00:00Z"));
  });
});

describe("collectRange: one count per hash", () => {
  it("dedupes a transaction seen by several addresses and record kinds", () => {
    const shared = row("0xaaa", "2026-11-10T12:00:00Z");
    const reader = readerOf({
      [`txlist:${TX_ADDRESSES[0]}`]: [shared],
      [`txlistinternal:${TX_ADDRESSES[1]}`]: [shared],
      [`tokentx:${TX_ADDRESSES[2]}`]: [shared, row("0xbbb", "2026-11-10T13:00:00Z")],
    });
    return collectRange(reader, 1, 100).then((m) => {
      expect([...m.keys()].sort()).toEqual(["0xaaa", "0xbbb"]);
    });
  });
});

describe("advance: chunked, checkpointed, weekly", () => {
  it("counts each week, skips anything before the start, and checkpoints to head", async () => {
    const reader = readerOf({
      [`txlist:${TX_ADDRESSES[0]}`]: [
        row("0x1", "2026-10-31T23:00:00Z", 11), // before the window
        row("0x2", "2026-11-01T00:00:00Z", 12), // Sunday 1 Nov
        row("0x3", "2026-11-07T23:59:59Z", 13), // same week
        row("0x4", "2026-11-08T00:00:00Z", 21), // next week (second chunk)
      ],
    });
    const start: TxState = { ...emptyTxState(), sinceBlock: 10 };
    const out = await advance(start, reader, { head: 25, chunkBlocks: 10, budgetMs: 1e9, now: () => 0 });
    expect(out.checkpointBlock).toBe(25);
    expect(out.weeks).toEqual({ "2026-11-01": 2, "2026-11-08": 1 });
  });

  it("stops at the budget and resumes from the checkpoint next time", async () => {
    let t = 0;
    const reader = readerOf({});
    const start: TxState = { ...emptyTxState(), sinceBlock: 0 };
    const out = await advance(start, reader, { head: 1000, chunkBlocks: 100, budgetMs: 2, now: () => (t += 1) });
    expect(out.checkpointBlock).toBe(99);
    const more = await advance(out, reader, { head: 1000, chunkBlocks: 100, budgetMs: 1e9, now: () => 0 });
    expect(more.checkpointBlock).toBe(1000);
  });
});

describe("summarize", () => {
  it("total, this week vs last, change and progress", () => {
    const state: TxState = {
      ...emptyTxState(),
      weeks: { "2026-11-01": 3000, "2026-12-06": 1000, "2026-12-13": 2000, "2026-12-20": 500 },
    };
    const s = summarize(state, Date.parse("2026-12-22T14:00:00Z"));
    expect(s.total).toBe(6500);
    expect(s.thisWeek).toEqual({ week: "2026-12-20", count: 500 });
    expect(s.lastWeek).toEqual({ week: "2026-12-13", count: 2000 });
    expect(s.changePct).toBe(-75);
    expect(s.progressPct).toBe(6.5);
    expect(s.weeks[0].week).toBe("2026-11-01");
    expect(s.weeks.at(-1)?.week).toBe("2026-12-20");
  });
  it("change is null when last week is zero", () => {
    const s = summarize({ ...emptyTxState(), weeks: { "2026-12-20": 5 } }, Date.parse("2026-12-22T00:00:00Z"));
    expect(s.changePct).toBeNull();
  });
});

describe("EtherscanClient", () => {
  const noWait = { delayMs: 0, sleep: async () => {} };

  it("reads an empty answer as no transactions", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ status: "0", message: "No transactions found", result: [] }))) as unknown as typeof fetch;
    const c = new EtherscanClient({ apiKey: "SECRETKEY", chainId: TX_CHAIN_ID, fetchImpl, ...noWait });
    expect(await c.list("txlist", TX_ADDRESSES[0], 1, 10)).toEqual([]);
  });

  it("splits a block range that holds more than 10,000 records", async () => {
    const calls: Array<[number, number]> = [];
    const fetchImpl = (async (url: string) => {
      const q = new URL(url).searchParams;
      const from = Number(q.get("startblock")), to = Number(q.get("endblock"));
      calls.push([from, to]);
      // Big ranges are full at every page; small ranges hold two records.
      const n = to - from > 50 ? 1000 : 2;
      const result = Array.from({ length: n }, (_, i) => ({ hash: `0x${from}-${to}-${i}`, from: "0x", to: "0x", blockNumber: String(from), timeStamp: "1" }));
      return new Response(JSON.stringify({ status: "1", message: "OK", result }));
    }) as unknown as typeof fetch;
    const c = new EtherscanClient({ apiKey: "K", chainId: TX_CHAIN_ID, fetchImpl, ...noWait });
    const rows = await c.list("txlist", TX_ADDRESSES[0], 0, 200);
    expect(calls.some(([f]) => f === 101)).toBe(true); // the second half was read on its own
    expect(rows.length).toBeGreaterThan(0);
  });

  it("never includes the key in an error message", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ status: "0", message: "NOTOK", result: "Invalid API Key SECRETKEY" }))) as unknown as typeof fetch;
    const c = new EtherscanClient({ apiKey: "SECRETKEY", chainId: TX_CHAIN_ID, fetchImpl, ...noWait });
    const err = await c.list("txlist", TX_ADDRESSES[0], 1, 10).then(() => null, (e: Error & { code?: string }) => e);
    expect(err?.code).toBe("key_invalid");
    expect(err?.message).not.toContain("SECRETKEY");
  });

  it("reports a missing key without calling the network", async () => {
    let called = false;
    const fetchImpl = (async () => { called = true; return new Response("{}"); }) as unknown as typeof fetch;
    const c = new EtherscanClient({ apiKey: undefined, chainId: TX_CHAIN_ID, fetchImpl, ...noWait });
    const err = await c.blockAt(TX_SINCE_MS, "after").then(() => null, (e: { code?: string }) => e);
    expect(err?.code).toBe("key_missing");
    expect(called).toBe(false);
  });
});

describe("classifyError", () => {
  it("maps each case and redacts the key", () => {
    expect(classifyError("Max rate limit reached", "ZQXKEY9").code).toBe("rate_limit");
    expect(classifyError("Missing/Invalid API Key", "ZQXKEY9").code).toBe("key_invalid");
    expect(classifyError("Free API access is not supported for this chain. Upgrade your plan", "ZQXKEY9").code).toBe("plan");
    const other = classifyError("boom with ZQXKEY9 inside", "ZQXKEY9");
    expect(other.code).toBe("unavailable");
    expect(other.message).not.toContain("ZQXKEY9");
  });
});

describe("refreshTxState", () => {
  const T0 = Date.parse("2026-12-22T14:00:00Z");

  function fakeRedis(lock: "ok" | "taken" | "refused", initial?: TxState) {
    const store = new Map<string, string>();
    if (initial) store.set(TX_STATE_KEY, JSON.stringify(initial));
    const writes: string[] = [];
    const client = {
      async get(k: string) { return store.get(k) ?? null; },
      async set(k: string, v: string) {
        if (k === TX_LOCK_KEY) {
          if (lock === "refused") throw new Error("Preview: not saved");
          return lock === "ok" ? "OK" : null;
        }
        writes.push(k);
        store.set(k, v);
        return "OK";
      },
      async del() { return 1; },
    };
    return { client: client as unknown as TxRedis, store, writes };
  }

  const reader = {
    async blockAt() { return 100; },
    async headBlock() { return 150; },
    async list() { return [] as TxRow[]; },
  };

  it("refreshes when stale and stores the checkpoint", async () => {
    const r = fakeRedis("ok");
    const out = await refreshTxState(r.client, reader, { now: () => T0, apiKeyPresent: true });
    expect(out.refreshed).toBe(true);
    expect(out.state.checkpointBlock).toBe(150);
    expect(parseTxState(r.store.get(TX_STATE_KEY))?.checkpointBlock).toBe(150);
  });

  it("serves stored state when another request holds the lock", async () => {
    const stored = { ...emptyTxState(), sinceBlock: 100, checkpointBlock: 120, weeks: { "2026-11-01": 9 }, updatedAt: 0 };
    const r = fakeRedis("taken", stored);
    const out = await refreshTxState(r.client, reader, { now: () => T0, apiKeyPresent: true });
    expect(out.refreshed).toBe(false);
    expect(out.state.weeks).toEqual({ "2026-11-01": 9 });
    expect(r.writes).toEqual([]);
  });

  it("on Preview (writes refused) serves stored state and writes nothing", async () => {
    const r = fakeRedis("refused");
    const out = await refreshTxState(r.client, reader, { now: () => T0, apiKeyPresent: true });
    expect(out.refreshed).toBe(false);
    expect(r.writes).toEqual([]);
  });

  it("does not refresh within the 10-minute interval", async () => {
    const fresh = { ...emptyTxState(), sinceBlock: 100, checkpointBlock: 150, headBlock: 150, updatedAt: T0 - 60_000 };
    const r = fakeRedis("ok", fresh);
    const out = await refreshTxState(r.client, reader, { now: () => T0, apiKeyPresent: true });
    expect(out.refreshed).toBe(false);
    expect(isStale(fresh, T0)).toBe(false);
    expect(isStale(fresh, T0 + 10 * 60_000)).toBe(true);
  });

  it("without a key, reports key_missing and writes nothing", async () => {
    const r = fakeRedis("ok");
    const out = await refreshTxState(r.client, reader, { now: () => T0, apiKeyPresent: false });
    expect(out.state.error?.code).toBe("key_missing");
    expect(r.writes).toEqual([]);
  });

  it("stores an explorer error and keeps the last checkpoint", async () => {
    const r = fakeRedis("ok", { ...emptyTxState(), sinceBlock: 100, checkpointBlock: 120, headBlock: 120, updatedAt: 0 });
    const failing = { ...reader, async headBlock() { throw new Error("network down"); } };
    const out = await refreshTxState(r.client, failing, { now: () => T0, apiKeyPresent: true });
    expect(out.state.checkpointBlock).toBe(120);
    expect(out.state.error?.code).toBe("unavailable");
    expect(r.writes).toContain(TX_STATE_KEY);
  });
});

describe("countUntil (reconciliation cutoff)", () => {
  it("counts only transactions before the cutoff", async () => {
    const reader = readerOf({
      [`txlist:${TX_ADDRESSES[0]}`]: [row("0x1", "2026-12-19T23:59:59Z"), row("0x2", "2026-12-20T00:00:00Z")],
    });
    expect(await countUntil(reader, 1, Date.parse("2026-12-20T00:00:00Z"), 100)).toBe(1);
  });
});
