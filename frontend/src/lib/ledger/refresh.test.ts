/**
 * The order inside one ledger refresh: requests marked paid are checked before the scan, within the
 * first fifth of the budget, so a long scan (the backfill) can't leave them unchecked.
 */
import { describe, expect, it, vi } from "vitest";
import { emptyLedger } from "./state";
import { LEDGER_KEY } from "./store";

const calls: Array<{ step: string; at: number; deadline?: number }> = [];

vi.mock("./scan", async (orig) => ({
  ...(await orig<typeof import("./scan")>()),
  defaultScanOptions: (budgetMs: number) => ({ clients: [], repeats: 1, parallel: 1, maxChunks: 1, deadline: Date.now() + budgetMs }),
  headBlock: vi.fn(async () => 90_000_000),
  // A scan that runs past the whole budget, as a backfill chunk on a slow RPC can.
  scanForward: vi.fn(async () => {
    calls.push({ step: "scan", at: Date.now() });
    vi.advanceTimersByTime(60_000);
    return { chunks: 1, added: 0, scannedTo: 69_299_065, caughtUp: false, stoppedBy: "budget" };
  }),
}));
vi.mock("./referrals", () => ({
  checkReferralPayouts: vi.fn(async (_r: unknown, _c: unknown, deadline: number) => {
    calls.push({ step: "payouts", at: Date.now(), deadline });
    return { checked: 3, added: 3 };
  }),
}));
vi.mock("./withdrawals", () => ({ recheckPending: vi.fn(async () => ({ checked: 0, counted: 0, dropped: 0 })) }));

describe("refreshLedger", () => {
  it("checks requests marked paid before scanning, even when the scan uses the whole budget", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const { refreshLedger } = await import("./refresh");
    const store = new Map<string, string>([[LEDGER_KEY, JSON.stringify(emptyLedger())]]);
    const redis = { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => (store.set(k, v), "OK") };

    const started = Date.now();
    const r = await refreshLedger(redis as never, 40_000);
    vi.useRealTimers();

    expect(calls.map((c) => c.step)).toEqual(["payouts", "scan"]);
    expect(calls[0].deadline).toBe(started + 8_000);
    expect(r).toMatchObject({ status: "scanned", referrals: { checked: 3, added: 3 } });
  });
});
