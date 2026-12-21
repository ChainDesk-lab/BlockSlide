/**
 * The X campaign routes end to end: signature, window, verification, post link, screenshot checks, one entry per
 * wallet and per post, the pool limit, review (approve creates a payout; reject frees the post), and the
 * screenshot route's access rules. Redis is in memory; blob, signature and verification are stubbed.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { X_CAMPAIGN } from "../config/campaigns";

class FakeRedis {
  hashes = new Map<string, Map<string, string>>();
  strings = new Map<string, string>();
  /** SET with NX, as the lock helper uses it. */
  async set(k: string, v: string, opts?: { NX?: boolean }) { if (opts?.NX && this.strings.has(k)) return null; this.strings.set(k, v); return "OK"; }
  async get(k: string) { return this.strings.get(k) ?? null; }
  async del(k: string) { return this.strings.delete(k) ? 1 : 0; }
  private h(k: string) { let m = this.hashes.get(k); if (!m) { m = new Map(); this.hashes.set(k, m); } return m; }
  async hGet(k: string, f: string) { return this.h(k).get(f) ?? undefined; }
  async hSetNX(k: string, f: string, v: string) { const m = this.h(k); if (m.has(f)) return false; m.set(f, v); return true; }
  async hSet(k: string, f: string, v: string) { this.h(k).set(f, v); return 1; }
  async hDel(k: string, f: string) { return this.h(k).delete(f) ? 1 : 0; }
  async hGetAll(k: string) { return Object.fromEntries(this.h(k)); }
  async hmGet(k: string, fields: string[]) { return fields.map((f) => this.h(k).get(f) ?? null); }
}

let redis: FakeRedis;
let sigValid = true;
let verifiedAs: boolean | null = true;
let adminAuth = false;
const put = vi.fn(async (pathname: string) => ({ pathname: pathname.replace(/\.(png|jpg)$/, "-abc.$1") }));
const get = vi.fn(async () => ({ statusCode: 200, stream: new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.close(); } }) }));

vi.mock("@vercel/blob", () => ({ put: (...a: unknown[]) => put(...(a as [string])), get: (...a: unknown[]) => get(...(a as [])) }));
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

import { POST as submit, GET as status } from "../../app/api/xcampaign/route";
import { GET as shot } from "../../app/api/xcampaign/screenshot/route";
import { GET as adminList, POST as decide } from "../../app/api/admin/xcampaign/route";

const IN_WINDOW = Date.parse(X_CAMPAIGN.startsAt) + 3_600_000;
const W = (n: number) => "0x" + n.toString(16).padStart(40, "0");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const post = (id: string) => `https://x.com/someone/status/${id}`;

function form(wallet: string, opts: { postUrl?: string; bytes?: Uint8Array; type?: string; size?: number } = {}) {
  const fd = new FormData();
  fd.set("address", wallet);
  fd.set("issuedAt", new Date(Date.now()).toISOString());
  fd.set("signature", "0x" + "ab".repeat(65));
  fd.set("postUrl", opts.postUrl ?? post("1234567890123"));
  const bytes = opts.bytes ?? PNG;
  fd.set("screenshot", new File([Buffer.from(bytes)], "shot.png", { type: opts.type ?? "image/png" }));
  return fd;
}
const req = (fd: FormData) => new NextRequest("http://localhost/api/xcampaign", { method: "POST", body: fd });

beforeEach(() => {
  redis = new FakeRedis();
  sigValid = true; verifiedAs = true; adminAuth = false;
  put.mockClear(); get.mockClear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(IN_WINDOW);
});
afterEach(() => { vi.useRealTimers(); });

describe("POST /api/xcampaign", () => {
  it("rejects a bad signature", async () => {
    sigValid = false;
    expect((await submit(req(form(W(1))))).status).toBe(401);
  });

  it("refuses outside the window", async () => {
    vi.setSystemTime(Date.parse(X_CAMPAIGN.startsAt) - 1000);
    expect((await submit(req(form(W(1))))).status).toBe(403);
  });

  it("verified GoodDollar players only", async () => {
    verifiedAs = false;
    expect((await submit(req(form(W(1))))).status).toBe(403);
    verifiedAs = null;
    expect((await submit(req(form(W(1))))).status).toBe(503);
  });

  it("checks the post link", async () => {
    const r = await submit(req(form(W(1), { postUrl: "https://example.com/x" })));
    expect(r.status).toBe(400);
    expect(put).not.toHaveBeenCalled();
  });

  it("checks the screenshot by its bytes and its size, not the file's type", async () => {
    expect((await submit(req(form(W(1), { bytes: new TextEncoder().encode("<html>"), type: "image/png" })))).status).toBe(400);
    const big = new Uint8Array(X_CAMPAIGN.maxBytes + 1); big.set(PNG, 0);
    expect((await submit(req(form(W(1), { bytes: big })))).status).toBe(413);
  });

  it("stores a pending entry with the screenshot as a private blob", async () => {
    const r = await submit(req(form(W(1))));
    expect(await r.json()).toEqual({ ok: true, status: "pending" });
    expect(put).toHaveBeenCalledWith(expect.stringMatching(/^xcampaign\//), expect.anything(), expect.objectContaining({ access: "private", contentType: "image/png" }));
    const entry = JSON.parse(redis.hashes.get("xcampaign:v1:entries")!.get(W(1))!);
    expect(entry).toMatchObject({ status: "pending", statusId: "1234567890123", postUrl: "https://x.com/someone/status/1234567890123" });
  });

  it("a second submit while the first is being saved is refused, not raced", async () => {
    redis.strings.set(`payouts:v1:lock:xcampaign:${W(1)}`, "other-request"); // another request holds this wallet's lock
    const r = await submit(req(form(W(1))));
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: "busy" });
    expect(redis.hashes.get("xcampaign:v1:entries")?.get(W(1))).toBeUndefined();
  });

  it("one entry per wallet, and one per post link", async () => {
    await submit(req(form(W(1))));
    expect((await submit(req(form(W(1), { postUrl: post("999999999") })))).status).toBe(409);
    expect((await submit(req(form(W(2))))).status).toBe(409); // same post id as wallet 1
  });

  it("closes when the pool's entries are used up", async () => {
    for (let i = 1; i <= 50; i++) redis.hashes.set("xcampaign:v1:entries", new Map([...(redis.hashes.get("xcampaign:v1:entries") ?? new Map()), [W(i), JSON.stringify({ wallet: W(i), status: "pending" })]]));
    expect((await submit(req(form(W(99))))).status).toBe(403);
  });
});

describe("review", () => {
  beforeEach(async () => { await submit(req(form(W(1)))); adminAuth = true; });
  const adminReq = (body: unknown) => new NextRequest("http://localhost/api/admin/xcampaign", { method: "POST", body: JSON.stringify(body), headers: { authorization: "Bearer x", "content-type": "application/json" } });

  it("approve creates one pending payout of the reward", async () => {
    expect((await decide(adminReq({ wallet: W(1), decision: "approve" }))).status).toBe(200);
    const payout = JSON.parse(redis.hashes.get("payouts:v2:items")!.get(`xcampaign:${W(1)}`)!);
    expect(payout).toMatchObject({ kind: "xcampaign", amountG: 100, status: "pending", payTo: W(1) });
    expect((await decide(adminReq({ wallet: W(1), decision: "approve" }))).status).toBe(409);
  });

  it("reject needs a reason; it frees the post so the player can send again", async () => {
    expect((await decide(adminReq({ wallet: W(1), decision: "reject" }))).status).toBe(400);
    expect((await decide(adminReq({ wallet: W(1), decision: "reject", reason: "The screenshot doesn't show the post." }))).status).toBe(200);
    expect(redis.hashes.get("xcampaign:v1:posts")!.has("1234567890123")).toBe(false);
    adminAuth = false;
    const again = await submit(req(form(W(1))));
    expect(again.status).toBe(200);
    expect(JSON.parse(redis.hashes.get("xcampaign:v1:entries")!.get(W(1))!).status).toBe("pending");
  });

  it("the player sees the reason and status; paid shows once the payout is paid", async () => {
    await decide(adminReq({ wallet: W(1), decision: "approve" }));
    const mine = async () => (await (await status(new NextRequest(`http://localhost/api/xcampaign?address=${W(1)}`))).json()).mine;
    expect((await mine()).status).toBe("approved");
    const payout = JSON.parse(redis.hashes.get("payouts:v2:items")!.get(`xcampaign:${W(1)}`)!);
    redis.hashes.get("payouts:v2:items")!.set(`xcampaign:${W(1)}`, JSON.stringify({ ...payout, status: "paid", txHash: "0x" + "d".repeat(64) }));
    expect((await mine()).status).toBe("paid");
  });

  it("the admin list needs an admin", async () => {
    adminAuth = false;
    expect((await adminList(new NextRequest("http://localhost/api/admin/xcampaign"))).status).toBe(401);
  });
});

describe("screenshots", () => {
  beforeEach(async () => { await submit(req(form(W(1)))); });
  const get_ = (wallet: string, headers: Record<string, string> = {}) =>
    shot(new NextRequest(`http://localhost/api/xcampaign/screenshot?wallet=${wallet}`, { headers }));

  it("refused to anyone else, including with no auth at all", async () => {
    expect((await get_(W(1))).status).toBe(401);
    expect((await get_(W(1), { "x-wallet": W(2), "x-issued": new Date(Date.now()).toISOString(), "x-signature": "0x12" })).status).toBe(401);
    expect(get).not.toHaveBeenCalled();
  });

  it("the entry's own wallet can see it (signed headers), and an admin can too", async () => {
    const own = await get_(W(1), { "x-wallet": W(1), "x-issued": new Date(Date.now()).toISOString(), "x-signature": "0x" + "ab".repeat(65) });
    expect(own.status).toBe(200);
    expect(own.headers.get("content-type")).toBe("image/png");
    expect(own.headers.get("cache-control")).toContain("no-store");
    adminAuth = true;
    expect((await get_(W(1))).status).toBe(200);
  });

  it("a missing or unknown entry is a 404, never a guessed file", async () => {
    adminAuth = true;
    expect((await get_(W(7))).status).toBe(404);
  });
});
