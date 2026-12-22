import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EtherscanClient, ExplorerError, classifyError, type TxRow, type TxAction } from "./etherscan";
import {
  advanceChunk, collectRange, countUntil, emptyTxState, endpointDone, isComplete, rollDaily,
  summarize, weekKey, weekStartMs, type SeenStore, type TxState,
} from "./engine";
import { TX_ADDRESSES, TX_CHAIN_ID, TX_MAX_CALLS, TX_REFRESH_MS, TX_SINCE_MS } from "./config";
import { refreshTxState, parseTxState, type TxStore, type RefreshReader } from "./refresh";
import { CachingReader } from "./cache";

const noWait = { delayMs: 0, sleep: async () => {} };
const A = TX_ADDRESSES[0], B = TX_ADDRESSES[1];

function row(hash: string, ts: string, block = 1): TxRow {
  return { hash, from: "0x", to: "0x", blockNumber: block, timeStamp: Date.parse(ts) / 1000 };
}

/** A reader serving rows by endpoint, only those inside the requested block range; counts calls. */
function fakeReader(rows: Partial<Record<string, TxRow[]>>, head = 1000, sinceBlock = 0) {
  let calls = 0;
  const reader: RefreshReader = {
    async list(action: TxAction, address: string, from: number, to: number) {
      calls++;
      return (rows[`${address}:${action}`] ?? []).filter((r) => r.blockNumber >= from && r.blockNumber <= to);
    },
    async blockAt() { calls++; return sinceBlock; },
    async headBlock() { calls++; return head; },
    get callCount() { return calls; },
  };
  return reader;
}

/** In-memory seen-store with the same contract as the Redis one. */
function memorySeen(): SeenStore & { size: () => number } {
  const m = new Map<string, string>();
  return {
    async addNew(entries) {
      const fresh = new Set<string>();
      for (const e of entries) if (!m.has(e.hash)) { m.set(e.hash, e.week); fresh.add(e.hash); }
      return fresh;
    },
    size: () => m.size,
  };
}

function memoryStore(initial?: TxState) {
  let state: string | null = initial ? JSON.stringify(initial) : null;
  let lockHeld = false;
  let lockMode: "ok" | "taken" | "refused" = "ok";
  const saves: TxState[] = [];
  const seen = memorySeen();
  const store: TxStore = {
    async load() { return parseTxState(state) ?? emptyTxState(); },
    async save(s) { saves.push(s); state = JSON.stringify(s); },
    async lock() {
      // The Redis store reports a refused write (Preview) as a failed lock, so does this fake.
      if (lockMode === "refused" || lockMode === "taken") return false;
      lockHeld = true;
      return true;
    },
    async unlock() { lockHeld = false; },
    seen,
  };
  return {
    store,
    saves,
    setLock(mode: "ok" | "taken" | "refused") { lockMode = mode; },
    get lockHeld() { return lockHeld; },
    get stored() { return state ? (JSON.parse(state) as TxState) : null; },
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
  it("dedupes a transaction seen by several addresses and record kinds", async () => {
    const shared = row("0xaaa", "2026-11-10T12:00:00Z");
    const reader = fakeReader({
      [`${A}:txlist`]: [shared],
      [`${B}:txlistinternal`]: [shared],
      [`${TX_ADDRESSES[2]}:tokentx`]: [shared, row("0xbbb", "2026-11-10T13:00:00Z")],
    });
    const m = await collectRange(reader, 0, 100);
    expect([...m.keys()].sort()).toEqual(["0xaaa", "0xbbb"]);
  });
});

describe("advanceChunk: per-endpoint checkpoints, exact dedupe", () => {
  it("moves only the endpoint's checkpoint and counts each hash once across endpoints", async () => {
    const shared = row("0xshared", "2026-11-03T10:00:00Z", 12);
    const reader = fakeReader({ [`${A}:txlist`]: [shared], [`${B}:txlist`]: [shared, row("0xnew", "2026-11-09T00:00:00Z", 15)] }, 50, 10);
    const seen = memorySeen();
    let s: TxState = { ...emptyTxState(), sinceBlock: 10, headBlock: 50 };
    s = await advanceChunk(s, { address: A, action: "txlist" }, reader, seen, 100);
    s = await advanceChunk(s, { address: B, action: "txlist" }, reader, seen, 100);
    expect(s.weeks).toEqual({ "2026-11-01": 1, "2026-11-08": 1 });
    expect(s.checkpoints[`${A}:txlist`]).toBe(50);
    expect(endpointDone(s, { address: A, action: "txlist" })).toBe(true);
    expect(endpointDone(s, { address: TX_ADDRESSES[2], action: "txlist" })).toBe(false);
  });

  it("drops transactions before the start", async () => {
    const reader = fakeReader({ [`${A}:txlist`]: [row("0x1", "2026-10-31T23:00:00Z", 12)] }, 50, 10);
    const s = await advanceChunk({ ...emptyTxState(), sinceBlock: 10, headBlock: 50 }, { address: A, action: "txlist" }, reader, memorySeen(), 100);
    expect(s.weeks).toEqual({});
  });

  it("a rerun over the same history adds nothing", async () => {
    const reader = fakeReader({ [`${A}:txlist`]: [row("0x2", "2026-11-02T00:00:00Z", 12)] }, 50, 10);
    const seen = memorySeen();
    const base: TxState = { ...emptyTxState(), sinceBlock: 10, headBlock: 50 };
    const once = await advanceChunk(base, { address: A, action: "txlist" }, reader, seen, 100);
    const again = await advanceChunk({ ...once, checkpoints: {} }, { address: A, action: "txlist" }, reader, seen, 100);
    expect(again.weeks).toEqual({ "2026-11-01": 1 });
  });
});

describe("refreshTxState", () => {
  const T0 = Date.parse("2026-12-22T14:00:00Z");
  const reader = (r: RefreshReader) => r;

  it("refreshes a stale state and finishes every endpoint when history is small", async () => {
    const m = memoryStore();
    const out = await refreshTxState(m.store, reader(fakeReader({}, 40, 10)), { now: () => T0, apiKeyPresent: true });
    expect(out.refreshed).toBe(true);
    expect(isComplete(out.state)).toBe(true);
    expect(m.lockHeld).toBe(false); // lock released
  });

  it("makes at most TX_MAX_CALLS calls per refresh and resumes next time", async () => {
    // Huge head: every endpoint needs many chunks, so the call cap is what stops the run.
    const m = memoryStore();
    const r = fakeReader({}, 10_000_000_000, 0);
    const out = await refreshTxState(m.store, r, { now: () => T0, apiKeyPresent: true });
    expect(r.callCount).toBeLessThanOrEqual(TX_MAX_CALLS);
    expect(isComplete(out.state)).toBe(false);
    expect(Object.keys(out.state.checkpoints).length).toBeGreaterThan(0);
  });

  it("does not refresh again within 30 minutes, and does after", async () => {
    const fresh: TxState = { ...emptyTxState(), sinceBlock: 10, headBlock: 40, updatedAt: T0 - 20 * 60_000 };
    const m = memoryStore(fresh);
    const r = fakeReader({}, 40, 10);
    expect((await refreshTxState(m.store, r, { now: () => T0, apiKeyPresent: true })).refreshed).toBe(false);
    expect(r.callCount).toBe(0);
    expect((await refreshTxState(m.store, r, { now: () => T0 + TX_REFRESH_MS, apiKeyPresent: true })).refreshed).toBe(true);
  });

  it("a taken lock serves stored state with no calls", async () => {
    const stored: TxState = { ...emptyTxState(), sinceBlock: 10, weeks: { "2026-11-01": 9 }, updatedAt: 0 };
    const m = memoryStore(stored);
    m.setLock("taken");
    const r = fakeReader({}, 40, 10);
    const out = await refreshTxState(m.store, r, { now: () => T0, apiKeyPresent: true });
    expect(out.refreshed).toBe(false);
    expect(out.state.weeks).toEqual({ "2026-11-01": 9 });
    expect(r.callCount).toBe(0);
  });

  it("on Preview (writes refused) serves stored state with no calls and no writes", async () => {
    const m = memoryStore(emptyTxState());
    m.setLock("refused");
    const r = fakeReader({}, 40, 10);
    const saves = m.saves.length;
    const out = await refreshTxState(m.store, r, { now: () => T0, apiKeyPresent: true });
    expect(out.refreshed).toBe(false);
    expect(r.callCount).toBe(0);
    expect(m.saves.length).toBe(saves);
  });

  it("without a key, reports key_missing and makes no calls", async () => {
    const m = memoryStore();
    const r = fakeReader({}, 40, 10);
    const out = await refreshTxState(m.store, r, { now: () => T0, apiKeyPresent: false });
    expect(out.state.error?.code).toBe("key_missing");
    expect(r.callCount).toBe(0);
  });

  it("a rate-limit error stops the run and keeps the last good counts", async () => {
    const stored: TxState = { ...emptyTxState(), sinceBlock: 10, headBlock: 40, checkpoints: { [`${A}:txlist`]: 40 }, weeks: { "2026-11-01": 7 }, updatedAt: 0 };
    const m = memoryStore(stored);
    const failing: RefreshReader = {
      ...fakeReader({}, 1000, 10),
      async list() { throw new ExplorerError("rate_limit", "Etherscan's request limit was reached"); },
    };
    const out = await refreshTxState(m.store, failing, { now: () => T0, apiKeyPresent: true });
    expect(out.state.error?.code).toBe("rate_limit");
    expect(out.state.weeks).toEqual({ "2026-11-01": 7 });
    expect(out.state.checkpoints[`${A}:txlist`]).toBe(40);
  });

  it("counts calls for the day and resets on a new UTC day", () => {
    expect(rollDaily({ date: "2026-12-22", calls: 40 }, T0)).toEqual({ date: "2026-12-22", calls: 40 });
    expect(rollDaily({ date: "2026-12-21", calls: 40 }, T0)).toEqual({ date: "2026-12-22", calls: 0 });
  });
});

describe("summarize", () => {
  it("total, this week vs last, change and progress", () => {
    const state: TxState = { ...emptyTxState(), weeks: { "2026-11-01": 3000, "2026-12-06": 1000, "2026-12-13": 2000, "2026-12-20": 500 } };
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
    expect(summarize({ ...emptyTxState(), weeks: { "2026-12-20": 5 } }, Date.parse("2026-12-22T00:00:00Z")).changePct).toBeNull();
  });
});

describe("EtherscanClient", () => {
  it("reads 'No transactions found' as an empty list", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ status: "0", message: "No transactions found", result: [] }))) as unknown as typeof fetch;
    const c = new EtherscanClient({ apiKey: "SECRETKEY", chainId: TX_CHAIN_ID, fetchImpl, ...noWait });
    expect(await c.list("txlist", A, 1, 10)).toEqual([]);
    expect(c.callCount).toBe(1);
  });

  it("splits a block range that holds more than 10,000 records", async () => {
    const calls: Array<[number, number]> = [];
    const fetchImpl = (async (url: string) => {
      const q = new URL(url).searchParams;
      const from = Number(q.get("startblock")), to = Number(q.get("endblock"));
      calls.push([from, to]);
      const n = to - from > 50 ? 1000 : 2;
      const result = Array.from({ length: n }, (_, i) => ({ hash: `0x${from}-${to}-${i}`, from: "0x", to: "0x", blockNumber: String(from), timeStamp: "1" }));
      return new Response(JSON.stringify({ status: "1", message: "OK", result }));
    }) as unknown as typeof fetch;
    const c = new EtherscanClient({ apiKey: "K", chainId: TX_CHAIN_ID, fetchImpl, ...noWait });
    const rows = await c.list("txlist", A, 0, 200);
    expect(calls.some(([f]) => f === 101)).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
  });

  it("never includes the key in an error message", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ status: "0", message: "NOTOK", result: "Invalid API Key SECRETKEY" }))) as unknown as typeof fetch;
    const c = new EtherscanClient({ apiKey: "SECRETKEY", chainId: TX_CHAIN_ID, fetchImpl, ...noWait });
    const err = await c.list("txlist", A, 1, 10).then(() => null, (e: Error & { code?: string }) => e);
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
  it("maps each case, names the call, and redacts the key", () => {
    expect(classifyError("Max rate limit reached", "ZQXKEY9").code).toBe("rate_limit");
    expect(classifyError("Community Free API Limit reached. Resets 2026-12-23 00:00:00 UTC.", "ZQXKEY9").code).toBe("rate_limit");
    expect(classifyError("Missing/Invalid API Key", "ZQXKEY9").code).toBe("key_invalid");
    expect(classifyError("Free API access is not supported for this chain. Upgrade your plan", "ZQXKEY9").code).toBe("plan");
    const other = classifyError("boom with ZQXKEY9 inside", "ZQXKEY9", "txlist");
    expect(other.code).toBe("unavailable");
    expect(other.message).toContain("(txlist)");
    expect(other.message).not.toContain("ZQXKEY9");
  });
});

describe("CachingReader", () => {
  const dir = mkdtempSync(join(tmpdir(), "txcount-cache-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it("reuses a cached list on rerun instead of calling the API", async () => {
    let calls = 0;
    const inner = { callCount: 0, async list() { calls++; inner.callCount = calls; return [row("0xc", "2026-11-05T00:00:00Z")]; } };
    const first = new CachingReader(inner, dir);
    expect(await first.list("txlist", A, 1, 100)).toHaveLength(1);
    const second = new CachingReader(inner, dir);
    expect(await second.list("txlist", A, 1, 100)).toHaveLength(1);
    expect(calls).toBe(1);
    expect(second.hits).toBe(1);
  });
});

describe("countUntil (reconciliation cutoff)", () => {
  it("counts only transactions before the cutoff", async () => {
    const reader = fakeReader({ [`${A}:txlist`]: [row("0x1", "2026-12-19T23:59:59Z", 5), row("0x2", "2026-12-20T00:00:00Z", 6)] });
    expect(await countUntil(reader, 1, Date.parse("2026-12-20T00:00:00Z"), 100)).toBe(1);
  });
});
