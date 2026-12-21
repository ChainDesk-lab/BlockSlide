/**
 * The feedback and campaign payout routes, end to end through their handlers: signature, window,
 * verification, one submission per wallet, place-in-line rewards, payouts created, and mark-paid rules.
 * Redis is an in-memory fake; the signature, verification and chain checks are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

class FakeRedis {
  hashes = new Map<string, Map<string, string>>();
  strings = new Map<string, string>();
  private h(k: string) { let m = this.hashes.get(k); if (!m) { m = new Map(); this.hashes.set(k, m); } return m; }
  async hSetNX(k: string, f: string, v: string) { const m = this.h(k); if (m.has(f)) return false; m.set(f, v); return true; }
  async hSet(k: string, f: string, v: string) { this.h(k).set(f, v); return 1; }
  async hExists(k: string, f: string) { return this.h(k).has(f); }
  async hGetAll(k: string) { return Object.fromEntries(this.h(k)); }
  async hmGet(k: string, fields: string[]) { return fields.map((f) => this.h(k).get(f) ?? null); }
  async get(k: string) { return this.strings.get(k) ?? null; }
  async incr(k: string) { const n = Number(this.strings.get(k) ?? 0) + 1; this.strings.set(k, String(n)); return n; }
}

let redis: FakeRedis;
let sigValid = true;
let verifiedAs: boolean | null = true;
let batch: unknown = { ok: true };

vi.mock("../../app/api/_lib/redis", () => ({ getRedis: async () => redis }));
vi.mock("../../app/api/_lib/verification", () => ({ getVerifications: async (a: string[]) => Object.fromEntries(a.map((x) => [x, verifiedAs])) }));
vi.mock("./referralStore", () => ({ verifyWalletSignature: async () => sigValid }));
vi.mock("./adminSession", () => ({
  adminFromRequest: async (_c: unknown, auth: string | null) => (auth === "Bearer admin" ? { address: "0xadmin" } : null),
  adminLabel: () => "0xadmin",
}));
vi.mock("./payoutVerify", () => ({ checkBatchPayment: async () => batch }));

import { POST as submit, GET as status } from "../../app/api/feedback/route";
import { COUNT_KEY, RESPONSES_KEY } from "./feedbackKeys";
import { GET as adminGet, POST as markPaid } from "../../app/api/admin/campaign-payouts/route";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";

const IN_WINDOW = Date.parse(FEEDBACK_CAMPAIGN.startsAt) + 3_600_000;
const WALLET = (n: number) => "0x" + n.toString(16).padStart(40, "0");
const answers = { q1: "Love it", q2: "Faster boards" };
const post = (body: unknown) => new NextRequest("http://localhost/api/feedback", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const sign = (address: string) => ({ address, issuedAt: new Date(Date.now()).toISOString(), signature: "0x" + "ab".repeat(65), answers });

beforeEach(() => {
  redis = new FakeRedis();
  sigValid = true;
  verifiedAs = true;
  batch = { ok: true };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(IN_WINDOW);
});
afterEach(() => { vi.useRealTimers(); });

describe("POST /api/feedback", () => {
  it("rejects a bad signature", async () => {
    sigValid = false;
    const res = await submit(post(sign(WALLET(1))));
    expect(res.status).toBe(401);
  });

  it("refuses outside the window, before and after", async () => {
    vi.setSystemTime(Date.parse(FEEDBACK_CAMPAIGN.startsAt) - 1000);
    expect((await submit(post(sign(WALLET(1))))).status).toBe(403);
    vi.setSystemTime(Date.parse(FEEDBACK_CAMPAIGN.endsAt) + 1000);
    expect((await submit(post(sign(WALLET(1))))).status).toBe(403);
  });

  it("requires the required answers", async () => {
    const res = await submit(post({ ...sign(WALLET(1)), answers: { q1: "only one" } }));
    expect(res.status).toBe(400);
  });

  it("only verified GoodDollar players; an unknown check is a retry, not a refusal", async () => {
    verifiedAs = false;
    expect((await submit(post(sign(WALLET(1))))).status).toBe(403);
    verifiedAs = null;
    expect((await submit(post(sign(WALLET(1))))).status).toBe(503);
  });

  it("the first 10 get 200 G$, then 100 G$, each with one pending payout", async () => {
    const first = await (await submit(post(sign(WALLET(1))))).json();
    expect(first).toEqual({ ok: true, rewardG: 200, poolFinished: false });
    for (let i = 2; i <= 10; i++) await submit(post(sign(WALLET(i))));
    const eleventh = await (await submit(post(sign(WALLET(11))))).json();
    expect(eleventh.rewardG).toBe(100);
    const payouts = [...redis.hashes.get("payouts:v2:items")!.values()].map((v) => JSON.parse(v));
    expect(payouts).toHaveLength(11);
    expect(payouts.find((p) => p.id === `feedback:${WALLET(1)}`)).toMatchObject({ kind: "feedback", amountG: 200, status: "pending", payTo: WALLET(1) });
  });

  it("one submission per wallet, even on a repeat", async () => {
    await submit(post(sign(WALLET(1))));
    const again = await submit(post(sign(WALLET(1))));
    expect(again.status).toBe(409);
    expect(redis.strings.get(COUNT_KEY)).toBe("1");
  });

  it("after the pool is used, feedback is still accepted with no reward", async () => {
    redis.strings.set(COUNT_KEY, "40");
    const res = await (await submit(post(sign(WALLET(77))))).json();
    expect(res).toEqual({ ok: true, rewardG: 0, poolFinished: true });
    expect(redis.hashes.get(RESPONSES_KEY)!.has(WALLET(77))).toBe(true);
    expect(redis.hashes.get("payouts:v2:items")).toBeUndefined();
  });

  it("stores only the configured answers", async () => {
    await submit(post({ ...sign(WALLET(1)), answers: { q1: "a", q2: "b", admin: "x" } }));
    const stored = JSON.parse(redis.hashes.get(RESPONSES_KEY)!.get(WALLET(1))!);
    expect(stored.answers).toEqual({ q1: "a", q2: "b" });
  });
});

describe("GET /api/feedback", () => {
  it("shows the campaign and this wallet's status, never the answers", async () => {
    await submit(post(sign(WALLET(1))));
    const body = await (await status(new NextRequest(`http://localhost/api/feedback?address=${WALLET(1)}`))).json();
    expect(body).toMatchObject({ open: true, count: 1, rewardsLeft: 39, nextRewardG: 200, submitted: true });
    expect(JSON.stringify(body)).not.toContain("Love it");
  });
});

describe("campaign payouts (admin)", () => {
  const adminReq = (url: string, init: { method?: string; body?: string } = {}) => new NextRequest(url, { method: init.method, body: init.body, headers: { authorization: "Bearer admin", "content-type": "application/json" } });
  const seedPending = async () => {
    await submit(post(sign(WALLET(1))));
    await submit(post(sign(WALLET(2))));
  };
  const hash = "0x" + "c".repeat(64);
  const ids = () => [`feedback:${WALLET(1)}`, `feedback:${WALLET(2)}`];

  it("refuses without an admin session", async () => {
    expect((await adminGet(new NextRequest("http://localhost/api/admin/campaign-payouts"))).status).toBe(401);
    expect((await markPaid(new NextRequest("http://localhost/api/admin/campaign-payouts", { method: "POST", body: "{}" }))).status).toBe(401);
  });

  it("exports the pending payouts as a Safe CSV", async () => {
    await seedPending();
    const text = await (await adminGet(adminReq("http://localhost/api/admin/campaign-payouts?format=safe-csv"))).text();
    expect(text.split("\n").filter(Boolean)).toHaveLength(3);
    expect(text).toContain(",200\n");
  });

  it("rejects a malformed hash and an empty selection", async () => {
    await seedPending();
    const badHash = await markPaid(adminReq("http://localhost/api/admin/campaign-payouts", { method: "POST", body: JSON.stringify({ txHash: "0x12", ids: ids() }) }));
    expect(badHash.status).toBe(400);
    const none = await markPaid(adminReq("http://localhost/api/admin/campaign-payouts", { method: "POST", body: JSON.stringify({ txHash: hash, ids: [] }) }));
    expect(none.status).toBe(400);
  });

  it("marks nothing when the batch doesn't pay every receiver in full, and says who was short", async () => {
    await seedPending();
    batch = { ok: false, reason: "partial", failures: [{ payTo: WALLET(2), amountG: 200, paidWei: 100n * 10n ** 18n }] };
    const res = await markPaid(adminReq("http://localhost/api/admin/campaign-payouts", { method: "POST", body: JSON.stringify({ txHash: hash, ids: ids() }) }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.failures).toEqual([{ payTo: WALLET(2), amountG: 200, paidG: 100 }]);
    const all = await (await adminGet(adminReq("http://localhost/api/admin/campaign-payouts?status=all"))).json();
    expect(all.items.every((p: { status: string }) => p.status === "pending")).toBe(true);
  });

  it("marks every selected payout paid with the batch's hash and the admin who did it", async () => {
    await seedPending();
    const res = await markPaid(adminReq("http://localhost/api/admin/campaign-payouts", { method: "POST", body: JSON.stringify({ txHash: hash, ids: ids() }) }));
    expect(await res.json()).toEqual({ ok: true, marked: 2 });
    const all = await (await adminGet(adminReq("http://localhost/api/admin/campaign-payouts?status=all"))).json();
    expect(all.items.every((p: { status: string; txHash: string; decidedBy: string }) => p.status === "paid" && p.txHash === hash && p.decidedBy === "0xadmin")).toBe(true);
  });

  it("won't pay the same payout twice", async () => {
    await seedPending();
    const body = JSON.stringify({ txHash: hash, ids: ids() });
    await markPaid(adminReq("http://localhost/api/admin/campaign-payouts", { method: "POST", body }));
    const again = await markPaid(adminReq("http://localhost/api/admin/campaign-payouts", { method: "POST", body }));
    expect(again.status).toBe(409);
  });
});
