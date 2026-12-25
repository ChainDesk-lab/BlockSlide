/**
 * The treasury alert: threshold parsing, the alert decisions (low → daily reminder → recovered, with a 5%
 * recovery margin), the message, and the cron route's auth, state handling and retry-on-failed-send.
 * The chain, Redis and Telegram are mocked: nothing is read from Celo and nothing is sent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  QUIET, REMINDER_MS, TREASURY_ALERT_KEY, alertMessage, alertThresholdWei, decideTreasuryAlert, formatG, hasRecovered, isLow,
  parseAlertState, readTreasury, type TreasuryReading,
} from "./treasury";

const G = (n: number) => BigInt(n) * 10n ** 18n;
const T = G(20_000);
const H = 60 * 60 * 1000;

describe("alertThresholdWei", () => {
  it("defaults to 20,000 G$ and accepts a whole number of G$", () => {
    expect(alertThresholdWei(undefined)).toBe(G(20_000));
    expect(alertThresholdWei("")).toBe(G(20_000));
    expect(alertThresholdWei("35000")).toBe(G(35_000));
    expect(alertThresholdWei(" 35,000 ")).toBe(G(35_000));
    expect(alertThresholdWei("35_000")).toBe(G(35_000));
  });
  it("ignores 0, negatives, decimals and junk (falls back to 20,000 G$)", () => {
    for (const bad of ["0", "-5", "1.5", "abc", "1e6", "9999999999999"]) expect(alertThresholdWei(bad)).toBe(G(20_000));
  });
});

describe("decideTreasuryAlert", () => {
  const t0 = 1_797_000_000_000;
  it("stays quiet while free G$ is at or above the line", () => {
    expect(decideTreasuryAlert(null, G(66_945), T, t0)).toEqual({ send: null, next: QUIET });
    expect(decideTreasuryAlert(QUIET, T, T, t0).send).toBeNull();
  });
  it("alerts once when free G$ drops below the line", () => {
    const d = decideTreasuryAlert(QUIET, T - 1n, T, t0);
    expect(d).toEqual({ send: "low", next: { low: true, since: t0, lastSentAt: t0 } });
    expect(decideTreasuryAlert(d.next, G(15_000), T, t0 + H).send).toBeNull();
    expect(decideTreasuryAlert(d.next, G(15_000), T, t0 + REMINDER_MS - 1).send).toBeNull();
  });
  it("reminds once a day while it stays low, keeping when the episode started", () => {
    const low = { low: true, since: t0, lastSentAt: t0 };
    const d = decideTreasuryAlert(low, G(12_000), T, t0 + REMINDER_MS);
    expect(d).toEqual({ send: "reminder", next: { low: true, since: t0, lastSentAt: t0 + REMINDER_MS } });
  });
  it("says it recovered only 5% above the line, so a balance at the line doesn't flap", () => {
    const low = { low: true, since: t0, lastSentAt: t0 };
    expect(decideTreasuryAlert(low, T, T, t0 + 3 * REMINDER_MS)).toEqual({ send: null, next: low }); // at the line: no reminder, still low
    expect(decideTreasuryAlert(low, G(20_999), T, t0 + H).send).toBeNull();
    expect(decideTreasuryAlert(low, G(21_000), T, t0 + H)).toEqual({ send: "recovered", next: { ...QUIET, lastSentAt: t0 + H } });
    expect(hasRecovered(G(21_000), T)).toBe(true);
    expect(isLow(T - 1n, T)).toBe(true);
  });
  it("after recovering, a new drop alerts again", () => {
    const after = { ...QUIET, lastSentAt: t0 };
    expect(decideTreasuryAlert(after, G(10_000), T, t0 + H).send).toBe("low");
  });
});

describe("parseAlertState", () => {
  it("reads a saved state and rejects anything else", () => {
    expect(parseAlertState(JSON.stringify({ low: true, since: 5, lastSentAt: 6 }))).toEqual({ low: true, since: 5, lastSentAt: 6 });
    expect(parseAlertState(JSON.stringify({ low: false, since: "x" }))).toEqual({ low: false, since: null, lastSentAt: null });
    expect(parseAlertState(null)).toBeNull();
    expect(parseAlertState("{")).toBeNull();
    expect(parseAlertState(JSON.stringify({ since: 1 }))).toBeNull();
  });
});

describe("alertMessage", () => {
  const live: TreasuryReading = { balance: G(28_000), reserved: G(10_000), free: G(18_000), weeklyPool: G(10_000), conversionLive: true, block: 1n };
  it("names free, balance and reserved G$, the line, how many pools are left and what to do", () => {
    const m = alertMessage("low", live, T, 0, 0);
    expect(m).toContain("treasury low");
    expect(m).toContain("Free <b>18,000 G$</b>");
    expect(m).toContain("balance 28,000 G$");
    expect(m).toContain("10,000 G$ is reserved");
    expect(m).toContain("alert line is 20,000 G$");
    expect(m).toContain("1 more weekly pool of 10,000 G$");
    expect(m).toContain("ACTION=pool-off");
  });
  it("before the upgrade it reports the balance only", () => {
    const m = alertMessage("reminder", { ...live, conversionLive: false, reserved: 0n, free: G(18_000), balance: G(18_000), weeklyPool: 0n }, T, 0, 2 * REMINDER_MS);
    expect(m).toContain("still low</b> (day 3)");
    expect(m).toContain("Balance <b>18,000 G$</b>");
    expect(m).not.toContain("weekly pool of");
  });
  it("recovery message", () => {
    expect(alertMessage("recovered", { ...live, free: G(30_000) }, T, 0, 0)).toContain("treasury recovered");
  });
  it("formatG rounds down to whole G$", () => {
    expect(formatG(G(66_945) + 999n)).toBe("66,945 G$");
  });
});

describe("readTreasury", () => {
  const client = (impl: Record<string, unknown> | "missing") => ({
    getBlockNumber: async () => 100n,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "balanceOf") return G(66_945);
      if (impl === "missing") throw new Error("execution reverted");
      return impl[functionName];
    },
  });
  it("before the upgrade (no IMPLEMENTATION_VERSION 9): reserved 0, free = balance", async () => {
    const r = await readTreasury(client("missing") as never);
    expect(r).toMatchObject({ balance: G(66_945), reserved: 0n, free: G(66_945), conversionLive: false, block: 100n });
  });
  it("after the upgrade: free = balance − reserved", async () => {
    const r = await readTreasury(client({ IMPLEMENTATION_VERSION: 9n, conversionReserved: G(10_000), conversionParams: [G(10_000), 0n, 0n, 0n] }) as never);
    expect(r).toMatchObject({ reserved: G(10_000), free: G(56_945), weeklyPool: G(10_000), conversionLive: true });
  });
});

// ─── The cron route ─────────────────────────────────────────────────────────

const kv = new Map<string, string>();
let redisUp = true;
vi.mock("../../app/api/_lib/redis", () => ({
  getRedis: async () => (redisUp ? { get: async (k: string) => kv.get(k) ?? null, set: async (k: string, v: string) => { kv.set(k, v); return "OK"; } } : null),
}));
let chain = { balance: G(66_945), reserved: 0n, pool: 0n, live: false };
vi.mock("viem", async (orig) => ({
  ...(await orig<typeof import("viem")>()),
  createPublicClient: () => ({
    getBlockNumber: async () => 85_000_000n,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "balanceOf") return chain.balance;
      if (!chain.live) throw new Error("execution reverted");
      return { IMPLEMENTATION_VERSION: 9n, conversionReserved: chain.reserved, conversionParams: [chain.pool, 0n, 0n, 0n] }[functionName];
    },
  }),
}));
const sent: string[] = [];
let notifyResult: "sent" | "not_configured" | "failed" = "sent";
vi.mock("./notify", () => ({ notifyOwner: async (html: string) => { sent.push(html); return notifyResult; } }));

async function cron(auth?: string) {
  const { GET } = await import("../../app/api/treasury/check/route");
  const res = await GET(new Request("http://localhost/api/treasury/check", { headers: auth ? { authorization: auth } : {} }));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("/api/treasury/check", () => {
  beforeEach(() => {
    kv.clear(); sent.length = 0; redisUp = true; notifyResult = "sent";
    chain = { balance: G(66_945), reserved: 0n, pool: 0n, live: false };
    vi.stubEnv("CRON_SECRET", "test-secret");
    vi.stubEnv("TREASURY_ALERT_G", "");
  });

  it("refuses without CRON_SECRET set, and without the right bearer", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await cron("Bearer test-secret")).body).toEqual({ error: "cron_secret_unset" });
    vi.stubEnv("CRON_SECRET", "test-secret");
    expect((await cron()).status).toBe(401);
    expect((await cron("Bearer wrong")).status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it("healthy treasury: no message, state saved as quiet", async () => {
    const r = await cron("Bearer test-secret");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ low: false, alert: null, free: G(66_945).toString(), conversionLive: false });
    expect(sent).toHaveLength(0);
    expect(JSON.parse(kv.get(TREASURY_ALERT_KEY)!)).toEqual(QUIET);
  });

  it("low after the upgrade (reserved counts as spent): one alert, then silence until the daily reminder", async () => {
    chain = { balance: G(28_000), reserved: G(10_000), pool: G(10_000), live: true };
    const r = await cron("Bearer test-secret");
    expect(r.body).toMatchObject({ low: true, alert: "low", notify: "sent", free: G(18_000).toString() });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Free <b>18,000 G$</b>");
    await cron("Bearer test-secret");
    expect(sent).toHaveLength(1);
    const saved = JSON.parse(kv.get(TREASURY_ALERT_KEY)!);
    kv.set(TREASURY_ALERT_KEY, JSON.stringify({ ...saved, lastSentAt: saved.lastSentAt - REMINDER_MS }));
    expect((await cron("Bearer test-secret")).body.alert).toBe("reminder");
    expect(sent).toHaveLength(2);
    chain.balance = G(40_000);
    expect((await cron("Bearer test-secret")).body.alert).toBe("recovered");
    expect(sent[2]).toContain("recovered");
  });

  it("a failed or unconfigured send is not saved, so the next run tries again", async () => {
    chain.balance = G(5_000);
    notifyResult = "not_configured";
    expect((await cron("Bearer test-secret")).body).toMatchObject({ alert: "low", notify: "not_configured" });
    expect(kv.has(TREASURY_ALERT_KEY)).toBe(false);
    notifyResult = "sent";
    expect((await cron("Bearer test-secret")).body).toMatchObject({ alert: "low", notify: "sent" });
    expect(sent).toHaveLength(2);
  });

  it("honours TREASURY_ALERT_G", async () => {
    vi.stubEnv("TREASURY_ALERT_G", "70000");
    expect((await cron("Bearer test-secret")).body).toMatchObject({ low: true, alert: "low", threshold: G(70_000).toString() });
  });

  it("no Redis: no message (every run would look like a new low)", async () => {
    redisUp = false;
    chain.balance = G(5_000);
    expect((await cron("Bearer test-secret")).body).toEqual({ error: "state_unavailable" });
    expect(sent).toHaveLength(0);
  });
});

describe("/api/treasury", () => {
  it("serves the reading publicly with a short edge cache", async () => {
    chain = { balance: G(28_000), reserved: G(10_000), pool: G(10_000), live: true };
    const { GET } = await import("../../app/api/treasury/route");
    const res = await GET();
    expect(res.headers.get("cache-control")).toContain("s-maxage=60");
    expect(await res.json()).toMatchObject({ balance: G(28_000).toString(), reserved: G(10_000).toString(), free: G(18_000).toString(), low: true });
  });
});
