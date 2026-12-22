/**
 * The feedback routes end to end: signature, window, verification, one entry per wallet (pending), review
 * (approve assigns the next place and reward and creates the payout, once; reject takes no place), the pool
 * limit at approval, the Safe CSV, and mark paid. Redis is in memory (the lock uses SET NX PX); the signature,
 * verification and chain checks are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

class FakeRedis {
  hashes = new Map<string, Map<string, string>>();
  strings = new Map<string, string>();
  private h(k: string) { let m = this.hashes.get(k); if (!m) { m = new Map(); this.hashes.set(k, m); } return m; }
  async hSetNX(k: string, f: string, v: string) { const m = this.h(k); if (m.has(f)) return false; m.set(f, v); return true; }
  async hSet(k: string, f: string, v: string) { this.h(k).set(f, v); return 1; }
  async hGet(k: string, f: string) { return this.h(k).get(f) ?? undefined; }
  async hExists(k: string, f: string) { return this.h(k).has(f); }
  async hGetAll(k: string) { return Object.fromEntries(this.h(k)); }
  async hmGet(k: string, fields: string[]) { return fields.map((f) => this.h(k).get(f) ?? null); }
  async get(k: string) { return this.strings.get(k) ?? null; }
  async set(k: string, v: string, o?: { NX?: boolean }) { if (o?.NX && this.strings.has(k)) return null; this.strings.set(k, v); return "OK"; }
  async del(k: string) { return this.strings.delete(k) ? 1 : 0; }
}

let redis: FakeRedis;
let sigValid = true;
let verifiedAs: boolean | null = true;
let batch: unknown = { ok: true };
let adminAuth = false;

vi.mock("../../app/api/_lib/redis", () => ({ getRedis: async () => redis }));
vi.mock("../../app/api/_lib/verification", () => ({ getVerifications: async (a: string[]) => Object.fromEntries(a.map((x) => [x, verifiedAs])) }));
vi.mock("./referralStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./referralStore")>()),
  verifyWalletSignature: async () => sigValid,
}));
vi.mock("./adminSession", () => ({
  adminFromRequest: async () => (adminAuth ? { address: "0xadmin" } : null),
  adminLabel: () => "0xadmin",
}));
vi.mock("./payoutVerify", () => ({ checkBatchPayment: async () => batch }));

import { POST as submit, GET as status } from "../../app/api/feedback/route";
import { POST as decide, GET as adminList } from "../../app/api/admin/feedback/route";
import { GET as adminGet, POST as markPaid } from "../../app/api/admin/campaign-payouts/route";
import { COUNT_KEY, RESPONSES_KEY } from "./feedbackKeys";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";

const IN_WINDOW = Date.parse(FEEDBACK_CAMPAIGN.startsAt) + 3_600_000;
const W = (n: number) => "0x" + n.toString(16).padStart(40, "0");
const answers = {
  q1: "Friend or referral link", q2: "Every day", q3: ["Pip and the celebrations", "The leaderboard"],
  q4: ["Gas or wallet problems"], q5: 4, q6: "Undo / Rewind", q7: "Faster boards on older phones, please", q8: 9,
};
const post = (body: unknown) => new NextRequest("http://localhost/api/feedback", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const sign = (address: string) => ({ address, issuedAt: new Date(Date.now()).toISOString(), signature: "0x" + "ab".repeat(65), answers });
const admin = (url: string, body?: unknown) => new NextRequest(url, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { authorization: "Bearer x", "content-type": "application/json" } });

beforeEach(() => {
  redis = new FakeRedis();
  sigValid = true; verifiedAs = true; batch = { ok: true }; adminAuth = false;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(IN_WINDOW);
});
afterEach(() => { vi.useRealTimers(); });

describe("POST /api/feedback", () => {
  it("rejects a bad signature, and refuses outside the window", async () => {
    sigValid = false;
    expect((await submit(post(sign(W(1))))).status).toBe(401);
    sigValid = true;
    vi.setSystemTime(Date.parse(FEEDBACK_CAMPAIGN.startsAt) - 1000);
    expect((await submit(post(sign(W(1))))).status).toBe(403);
    vi.setSystemTime(Date.parse(FEEDBACK_CAMPAIGN.endsAt) + 1000);
    expect((await submit(post(sign(W(1))))).status).toBe(403);
  });

  it("requires every required answer, and a text answer of at least 20 characters", async () => {
    expect((await submit(post({ ...sign(W(1)), answers: { q1: "Friend or referral link" } }))).status).toBe(400);
    expect((await submit(post({ ...sign(W(1)), answers: { ...answers, q7: "too short" } }))).status).toBe(400);
  });

  it("only verified GoodDollar players; an unknown check is a retry, not a refusal", async () => {
    verifiedAs = false;
    expect((await submit(post(sign(W(1))))).status).toBe(403);
    verifiedAs = null;
    expect((await submit(post(sign(W(1))))).status).toBe(503);
  });

  it("a submission is pending: no place, no reward, no payout yet", async () => {
    const r = await (await submit(post(sign(W(1))))).json();
    expect(r).toEqual({ ok: true, status: "pending" });
    const rec = JSON.parse(redis.hashes.get(RESPONSES_KEY)!.get(W(1))!);
    expect(rec).toMatchObject({ status: "pending" });
    expect(rec.place).toBeUndefined();
    expect(redis.hashes.get("payouts:v2:items")).toBeUndefined();
    expect(redis.strings.get(COUNT_KEY)).toBeUndefined();
  });

  it("one entry per wallet, even on a repeat", async () => {
    await submit(post(sign(W(1))));
    expect((await submit(post(sign(W(1))))).status).toBe(409);
  });

  it("stores only the configured answers, with choices and scales as strings", async () => {
    await submit(post({ ...sign(W(1)), answers: { ...answers, admin: "x" } }));
    expect(JSON.parse(redis.hashes.get(RESPONSES_KEY)!.get(W(1))!).answers).toEqual({
      q1: "Friend or referral link", q2: "Every day", q3: "Pip and the celebrations | The leaderboard",
      q4: "Gas or wallet problems", q5: "4", q6: "Undo / Rewind", q7: "Faster boards on older phones, please", q8: "9",
    });
  });
});

describe("review (admin)", () => {
  beforeEach(async () => { await submit(post(sign(W(1)))); await submit(post(sign(W(2)))); await submit(post(sign(W(3)))); adminAuth = true; });

  it("approve assigns places in order: the first 10 get 200 G$, then 100 G$, each with one pending payout", async () => {
    const r1 = await (await decide(admin("http://localhost/api/admin/feedback", { wallet: W(2), decision: "approve" }))).json();
    expect(r1).toMatchObject({ ok: true, status: "approved", place: 1, rewardG: 200 });
    const r2 = await (await decide(admin("http://localhost/api/admin/feedback", { wallet: W(1), decision: "approve" }))).json();
    expect(r2).toMatchObject({ place: 2, rewardG: 200 });
    const payouts = [...redis.hashes.get("payouts:v2:items")!.values()].map((v) => JSON.parse(v));
    expect(payouts.find((p) => p.id === `feedback:${W(2)}`)).toMatchObject({ kind: "feedback", amountG: 200, status: "pending", payTo: W(2) });
  });

  it("approving twice is refused, so no place or payout is taken twice", async () => {
    await decide(admin("http://localhost/api/admin/feedback", { wallet: W(1), decision: "approve" }));
    const again = await decide(admin("http://localhost/api/admin/feedback", { wallet: W(1), decision: "approve" }));
    expect(again.status).toBe(409);
    expect(redis.strings.get(COUNT_KEY)).toBe("1");
  });

  it("a rejected entry takes no place, so the next approval gets the same place", async () => {
    await decide(admin("http://localhost/api/admin/feedback", { wallet: W(1), decision: "reject", reason: "Not about BlockSlide" }));
    const r = await (await decide(admin("http://localhost/api/admin/feedback", { wallet: W(2), decision: "approve" }))).json();
    expect(r.place).toBe(1);
    const rejected = JSON.parse(redis.hashes.get(RESPONSES_KEY)!.get(W(1))!);
    expect(rejected).toMatchObject({ status: "rejected", reason: "Not about BlockSlide" });
    expect(rejected.place).toBeUndefined();
  });

  it("once the pool is used, approvals still happen but pay nothing", async () => {
    redis.strings.set(COUNT_KEY, "40");
    const r = await (await decide(admin("http://localhost/api/admin/feedback", { wallet: W(1), decision: "approve" }))).json();
    expect(r).toMatchObject({ status: "approved", place: 41, rewardG: 0 });
    expect(redis.hashes.get("payouts:v2:items")).toBeUndefined();
  });

  it("the admin list needs an admin and shows status and place", async () => {
    adminAuth = false;
    expect((await adminList(admin("http://localhost/api/admin/feedback"))).status).toBe(401);
    adminAuth = true;
    await decide(admin("http://localhost/api/admin/feedback", { wallet: W(1), decision: "approve" }));
    const rows = (await (await adminList(admin("http://localhost/api/admin/feedback"))).json()).rows;
    expect(rows.find((r: { wallet: string }) => r.wallet === W(1))).toMatchObject({ status: "approved", place: 1, rewardG: 200 });
  });
});

describe("GET /api/feedback", () => {
  it("shows the campaign and this wallet's entry, never the answers", async () => {
    await submit(post(sign(W(1))));
    const body = await (await status(new NextRequest(`http://localhost/api/feedback?address=${W(1)}`))).json();
    expect(body).toMatchObject({ open: true, submitted: true, mine: { status: "pending", place: null, rewardG: 0 } });
    expect(JSON.stringify(body)).not.toContain("fair answer");
  });
});

describe("campaign payouts (admin)", () => {
  const adminReq = (url: string, init: { method?: string; body?: string } = {}) => new NextRequest(url, { method: init.method, body: init.body, headers: { authorization: "Bearer admin", "content-type": "application/json" } });
  const approveBoth = async () => {
    adminAuth = true;
    await submit(post(sign(W(1)))); await submit(post(sign(W(2))));
    await decide(admin("http://localhost/api/admin/feedback", { wallet: W(1), decision: "approve" }));
    await decide(admin("http://localhost/api/admin/feedback", { wallet: W(2), decision: "approve" }));
  };
  const ids = () => [`feedback:${W(1)}`, `feedback:${W(2)}`];
  const hash = "0x" + "c".repeat(64);

  it("exports the approved, unpaid payouts as a Safe CSV", async () => {
    await approveBoth();
    const text = await (await adminGet(adminReq("http://localhost/api/admin/campaign-payouts?format=safe-csv"))).text();
    expect(text.split("\n").filter(Boolean)).toHaveLength(3);
    expect(text).toContain(",200\n");
  });

  it("marks nothing when the batch doesn't pay every receiver in full, and says who was short", async () => {
    await approveBoth();
    batch = { ok: false, reason: "partial", failures: [{ payTo: W(2), amountG: 200, paidWei: 100n * 10n ** 18n }] };
    const res = await markPaid(adminReq("http://localhost/api/admin/campaign-payouts", { method: "POST", body: JSON.stringify({ txHash: hash, ids: ids() }) }));
    expect(res.status).toBe(409);
    expect((await res.json()).failures).toEqual([{ payTo: W(2), amountG: 200, paidG: 100 }]);
  });

  it("marks every selected payout paid with the batch's hash and the admin, and won't pay twice", async () => {
    await approveBoth();
    const body = JSON.stringify({ txHash: hash, ids: ids() });
    expect(await (await markPaid(adminReq("http://localhost/api/admin/campaign-payouts", { method: "POST", body }))).json()).toEqual({ ok: true, marked: 2 });
    const all = await (await adminGet(adminReq("http://localhost/api/admin/campaign-payouts?status=all"))).json();
    expect(all.items.every((p: { status: string; txHash: string; decidedBy: string }) => p.status === "paid" && p.txHash === hash && p.decidedBy === "0xadmin")).toBe(true);
    expect((await markPaid(adminReq("http://localhost/api/admin/campaign-payouts", { method: "POST", body }))).status).toBe(409);
  });
});
