/**
 * The shared-funder check (lib/funding.ts) as pure functions, and the admin route that runs it
 * (/api/referrals/payouts/funding) with Blockscout and Redis faked. Nothing touches the network.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  CELO_TOKEN_ADDRESS, describeFlag, fundingFlags, infrastructureReason, knownInfrastructure, sharedFunderCandidates, summarizeSenders,
  type AddressInfo, type WalletFunding,
} from "./funding";
import { FUNDING_WALLET_ADDRESS, GOODDOLLAR_FAUCET_ADDRESS } from "./constants";
import { PAYOUTS_KEY, type PayoutRequest } from "./referrals";

const a = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const REFERRER = a(0x100);
const R = [a(1), a(2), a(3), a(4), a(5)];
const FUNDER = a(0xf0);
const FAUCET = GOODDOLLAR_FAUCET_ADDRESS.toLowerCase();
const OWNER = FUNDING_WALLET_ADDRESS.toLowerCase();

const sender = (celo = 0.5, n = 1) => ({ n, celo, first: "2026-11-20T10:00:00.000Z", last: "2026-11-21T10:00:00.000Z" });
/** wallet -> the wallets that sent it CELO */
function fundingOf(map: Record<string, string[]>): Record<string, WalletFunding | null> {
  return Object.fromEntries(Object.entries(map).map(([w, from]) => [w, { address: w, senders: Object.fromEntries(from.map((f) => [f, sender()])), complete: true }]));
}
const notInfra = () => false;

describe("fundingFlags", () => {
  it("flags one wallet that funded 3 or more of the referrals, not 2", () => {
    const flags = fundingFlags({ referrer: REFERRER, referrals: R, funding: fundingOf({ [R[0]]: [FUNDER], [R[1]]: [FUNDER], [R[2]]: [FUNDER] }), infrastructure: notInfra });
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ kind: "shared_funder", funder: FUNDER, alsoFundedReferrer: false });
    expect((flags[0] as { links: unknown[] }).links).toHaveLength(3);
    expect(fundingFlags({ referrer: REFERRER, referrals: R, funding: fundingOf({ [R[0]]: [FUNDER], [R[1]]: [FUNDER] }), infrastructure: notInfra })).toEqual([]);
  });

  it("says when the shared funder also funded the referrer", () => {
    const funding = fundingOf({ [R[0]]: [FUNDER], [R[1]]: [FUNDER], [R[2]]: [FUNDER], [REFERRER]: [FUNDER] });
    expect(fundingFlags({ referrer: REFERRER, referrals: R, funding, infrastructure: notInfra })[0]).toMatchObject({ alsoFundedReferrer: true });
  });

  it("flags a referral funded by the referrer, or by another referral in the same request, even once", () => {
    const flags = fundingFlags({ referrer: REFERRER, referrals: R, funding: fundingOf({ [R[0]]: [REFERRER], [R[3]]: [R[1]] }), infrastructure: notInfra });
    expect(flags.map((f) => f.kind)).toEqual(["funded_by_referrer", "funded_by_referral"]);
    expect(flags[0]).toMatchObject({ link: { from: REFERRER, to: R[0] } });
    expect(flags[1]).toMatchObject({ link: { from: R[1], to: R[3] } });
  });

  it("leaves shared infrastructure out: the faucet, our wallet, and anything the lookup calls infrastructure", () => {
    const known = knownInfrastructure("");
    const funding = fundingOf({ [R[0]]: [FAUCET, OWNER, FUNDER], [R[1]]: [FAUCET, OWNER, FUNDER], [R[2]]: [FAUCET, OWNER, FUNDER] });
    expect(fundingFlags({ referrer: REFERRER, referrals: R, funding, infrastructure: (x) => known.has(x) || x === FUNDER })).toEqual([]);
    expect(fundingFlags({ referrer: REFERRER, referrals: R, funding, infrastructure: (x) => known.has(x) }).map((f) => (f as { funder: string }).funder)).toEqual([FUNDER]);
  });

  it("wallets that couldn't be read add nothing", () => {
    expect(fundingFlags({ referrer: REFERRER, referrals: R, funding: { [R[0]]: null, [R[1]]: null }, infrastructure: notInfra })).toEqual([]);
  });
});

describe("which funders are worth looking up", () => {
  it("only those shared by 3+ referrals, not known infrastructure, the referrer or a referral", () => {
    const known = knownInfrastructure("");
    const funding = fundingOf({ [R[0]]: [FUNDER, FAUCET, REFERRER, R[1], a(0xf1)], [R[1]]: [FUNDER, FAUCET, REFERRER], [R[2]]: [FUNDER, FAUCET, REFERRER, R[1], a(0xf1)] });
    expect(sharedFunderCandidates(REFERRER, R, funding, known)).toEqual([FUNDER]);
  });

  it("FUNDING_INFRA_ADDRESSES adds wallets (any case), ignoring anything that isn't an address", () => {
    const known = knownInfrastructure(` 0x6816E23A509A0c8ba9C5877Ca5209574e7e5e112 , nonsense, ${FAUCET}`);
    expect(known.get("0x6816e23a509a0c8ba9c5877ca5209574e7e5e112")).toBe("listed in FUNDING_INFRA_ADDRESSES");
    expect(known.get(FAUCET)).toBe("GoodDollar faucet");
    expect(known.has("nonsense")).toBe(false);
    expect(known.get(OWNER)).toBe("BlockSlide owner wallet");
  });
});

describe("infrastructureReason", () => {
  const info = (o: Partial<AddressInfo>): AddressInfo => ({ isContract: false, delegated: false, name: null, txCount: 10, transferCount: 10, ...o });
  it("DEX and exchange contracts, and very busy contracts or wallets, are infrastructure", () => {
    expect(infrastructureReason(info({ isContract: true, name: "UniswapV3Pool" }))).toMatch(/DEX/);
    expect(infrastructureReason(info({ isContract: true, name: "Broker" , txCount: 50_000 }))).toMatch(/high-volume contract/);
    expect(infrastructureReason(info({ isContract: true, transferCount: 200_000 }))).toMatch(/high-volume contract/);
    expect(infrastructureReason(info({ txCount: 150_000 }))).toMatch(/high-volume wallet/);
  });
  it("an ordinary wallet, including one that delegates to code (EIP-7702), is a person's wallet", () => {
    expect(infrastructureReason(info({}))).toBeNull();
    expect(infrastructureReason(info({ isContract: true, delegated: true, name: "MetaMask Swap DeleGator", txCount: 2_000 }))).toBeNull();
    expect(infrastructureReason(info({ isContract: true, name: "Disperse", txCount: 300 }))).toBeNull(); // a small contract still flags
  });
});

describe("summarizeSenders", () => {
  it("adds up each sender's CELO once per transfer, across the three Blockscout lists", () => {
    const wei = (c: number) => BigInt(Math.round(c * 1e6)) * 10n ** 12n;
    const s = summarizeSenders(R[0], [
      { hash: "0xA", from: FUNDER, wei: wei(0.5), at: "2026-11-20T10:00:00Z" },
      { hash: "0xa", from: FUNDER.toUpperCase().replace("0X", "0x"), wei: wei(0.5), at: "2026-11-20T10:00:00Z" }, // the same transfer, listed twice
      { hash: "0xB", from: FUNDER, wei: wei(0.25), at: "2026-11-22T10:00:00Z" },
      { hash: "0xC", from: R[0], wei: wei(1), at: "2026-11-21T10:00:00Z" }, // to itself
      { hash: "0xD", from: a(0xf1), wei: 0n, at: "2026-11-21T10:00:00Z" }, // nothing sent
    ]);
    expect(s).toEqual({ [FUNDER]: { n: 2, celo: 0.75, first: "2026-11-20T10:00:00Z", last: "2026-11-22T10:00:00Z" } });
  });
});

describe("describeFlag", () => {
  it("puts each flag in plain words for the admin", () => {
    const name = (x: string) => (x === REFERRER ? "Altaf (the referrer)" : x === FUNDER ? "0x00…00f0" : `ref-${parseInt(x, 16)}`);
    const shared = describeFlag({ kind: "shared_funder", funder: FUNDER, alsoFundedReferrer: true, links: [1, 2, 3].map((i) => ({ from: FUNDER, to: a(i), ...sender(0.6) })) }, name, 10);
    expect(shared.title).toBe("0x00…00f0 sent CELO to 3 of the 10 referrals, and to the referrer.");
    expect(shared.details[0]).toBe("ref-1: 0.6 CELO, first on 2026-11-20");
    expect(describeFlag({ kind: "funded_by_referrer", link: { from: REFERRER, to: a(2), ...sender(0.1, 2) } }, name, 10).title)
      .toBe("The referrer sent CELO to referral ref-2: 0.1 CELO in 2 transfers, first on 2026-11-20.");
    expect(describeFlag({ kind: "funded_by_referral", link: { from: a(1), to: a(2), ...sender() } }, name, 10).title)
      .toBe("Referral ref-1 sent CELO to referral ref-2 in the same request: 0.5 CELO, first on 2026-11-20.");
  });
});

// ── The admin route, with Blockscout and Redis faked ──────────────────────────

const strings = new Map<string, string>();
const hashes = new Map<string, Map<string, string>>();
const h = (k: string) => (hashes.get(k) ?? hashes.set(k, new Map()).get(k)) as Map<string, string>;
const fakeRedis = {
  get: async (k: string) => strings.get(k) ?? null,
  set: async (k: string, v: string) => { strings.set(k, v); return "OK"; },
  hGet: async (k: string, f: string) => h(k).get(f) ?? null,
};
vi.mock("../../app/api/_lib/redis", () => ({ getRedis: async () => fakeRedis }));

/** Fake Blockscout: incoming CELO per wallet (from, CELO), address details, and the URLs asked for. */
let incoming: Record<string, Array<{ from: string; celo: number; kind?: "tx" | "internal" | "token" }>> = {};
let details: Record<string, Partial<AddressInfo> & { proxy?: string }> = {};
let unreadable = new Set<string>();
let rateLimitOnce = new Set<string>();
const calls: string[] = [];
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

function blockscout(url: string): Response {
  calls.push(url);
  const u = new URL(url);
  const m = u.pathname.match(/\/addresses\/(0x[0-9a-f]{40})(?:\/(\w[\w-]*))?$/);
  if (!m) return new Response("not found", { status: 404 });
  const [, addr, list] = m;
  if (unreadable.has(addr)) return new Response("not found", { status: 404 });
  if (rateLimitOnce.delete(url)) return new Response("slow down", { status: 429 });
  const moves = incoming[addr] ?? [];
  const at = "2026-11-20T10:00:00.000000Z";
  const wei = (c: number) => (BigInt(Math.round(c * 1e6)) * 10n ** 12n).toString();
  if (list === "transactions") {
    // Two pages, to check paging is followed.
    const items = moves.filter((x) => (x.kind ?? "tx") === "tx").map((x, i) => ({ hash: `0x${addr.slice(-4)}${i}`, from: { hash: x.from }, to: { hash: addr }, value: wei(x.celo), status: "ok", timestamp: at }));
    const page = u.searchParams.get("page") === "2" ? 2 : 1;
    return ok({ items: page === 1 ? items.slice(0, 1) : items.slice(1), next_page_params: page === 1 && items.length > 1 ? { page: 2 } : null });
  }
  if (list === "internal-transactions") {
    return ok({ items: moves.filter((x) => x.kind === "internal").map((x, i) => ({ transaction_hash: `0xi${i}`, from: { hash: x.from }, to: { hash: addr }, value: wei(x.celo), success: true, timestamp: at })), next_page_params: null });
  }
  if (list === "token-transfers") {
    expect(u.searchParams.get("token")).toBe(CELO_TOKEN_ADDRESS);
    return ok({ items: moves.filter((x) => x.kind === "token").map((x, i) => ({ transaction_hash: `0xt${i}`, from: { hash: x.from }, to: { hash: addr }, total: { value: wei(x.celo) }, timestamp: at })), next_page_params: null });
  }
  const d = details[addr] ?? {};
  if (list === "counters") return ok({ transactions_count: String(d.txCount ?? 5), token_transfers_count: String(d.transferCount ?? 5) });
  if (!list) return ok({ is_contract: d.isContract ?? false, name: d.name ?? null, proxy_type: d.proxy ?? null, implementations: [] });
  return new Response("not found", { status: 404 });
}

const OWNER_KEY = "owner-key-for-tests";
async function check(id: string, key = OWNER_KEY) {
  const { GET } = await import("../../app/api/referrals/payouts/funding/route");
  const res = await GET(new NextRequest(`http://localhost/api/referrals/payouts/funding?id=${id}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }));
  return { status: res.status, body: await res.json() };
}
function pending(invitees: string[]): string {
  const r: PayoutRequest = {
    id: "req-1", inviter: REFERRER, payTo: REFERRER, invitees, count: invitees.length, amountG: invitees.length * 2_635, rewardPerReferralG: 2_635,
    status: "pending", createdAt: Date.now(), snapshot: { joined: 10, played: 10, verified: 10, eligible: 10 }, rules: 2,
  };
  h(PAYOUTS_KEY).set(r.id, JSON.stringify(r));
  return r.id;
}

describe("the funding check on the admin page", () => {
  beforeEach(() => {
    vi.resetModules();
    strings.clear(); hashes.clear(); calls.length = 0;
    incoming = {}; details = {}; unreadable = new Set(); rateLimitOnce = new Set();
    process.env.REFERRALS_EXPORT_SECRET = OWNER_KEY;
    delete process.env.FUNDING_INFRA_ADDRESSES;
    vi.stubGlobal("fetch", async (url: string) => blockscout(String(url)));
    return () => vi.unstubAllGlobals();
  });

  it("is for admins only, and needs a request that exists", async () => {
    expect((await check("req-1", "")).status).toBe(401);
    expect((await check("req-1", "wrong")).status).toBe(401);
    expect((await check("nope")).status).toBe(404);
  });

  it("shows a red flag for a funder shared by 3 referrals, with the details, and never changes the request", async () => {
    const id = pending(R);
    incoming = { [R[0]]: [{ from: FUNDER, celo: 0.6 }], [R[1]]: [{ from: FUNDER, celo: 0.6, kind: "internal" }], [R[2]]: [{ from: FUNDER, celo: 0.6, kind: "token" }], [REFERRER]: [{ from: FUNDER, celo: 1 }] };
    const { status, body } = await check(id);
    expect(status).toBe(200);
    expect(body.flags).toHaveLength(1);
    expect(body.flags[0]).toMatchObject({ kind: "shared_funder", funder: FUNDER, alsoFundedReferrer: true });
    expect(body.flags[0].links.map((l: { to: string }) => l.to)).toEqual([R[0], R[1], R[2]]);
    expect(body.partial).toBe(false);
    expect(JSON.parse(h(PAYOUTS_KEY).get(id) as string).status).toBe("pending"); // flag only
  });

  it("flags a referral funded by the referrer and one funded by another referral", async () => {
    const id = pending(R);
    incoming = { [R[0]]: [{ from: REFERRER, celo: 0.2 }, { from: REFERRER, celo: 0.1 }], [R[3]]: [{ from: R[1], celo: 0.3 }] };
    const { body } = await check(id);
    expect(body.flags.map((f: { kind: string }) => f.kind)).toEqual(["funded_by_referrer", "funded_by_referral"]);
    expect(body.flags[0].link).toMatchObject({ from: REFERRER, to: R[0], n: 2, celo: 0.3 });
  });

  it("ignores the GoodDollar faucet, our owner wallet, DEX pools and exchanges, and says it did", async () => {
    const id = pending(R);
    const POOL = a(0xd0), EXCHANGE = a(0xe0);
    details = { [POOL]: { isContract: true, name: "UniswapV3Pool" }, [EXCHANGE]: { txCount: 2_000_000 } };
    incoming = Object.fromEntries(R.slice(0, 4).map((r) => [r, [{ from: FAUCET, celo: 0.1 }, { from: OWNER, celo: 0.1 }, { from: POOL, celo: 1 }, { from: EXCHANGE, celo: 2 }]]));
    const { body } = await check(id);
    expect(body.flags).toEqual([]);
    expect(body.ignored.map((i: { address: string }) => i.address).sort()).toEqual([OWNER, FAUCET, POOL, EXCHANGE].sort());
    expect(body.ignored.find((i: { address: string }) => i.address === FAUCET)).toMatchObject({ reason: "GoodDollar faucet", referrals: 4 });
    expect(body.ignored.find((i: { address: string }) => i.address === POOL).reason).toMatch(/DEX/);
  });

  it("a shared funder that is a person's EIP-7702 wallet is still flagged", async () => {
    const id = pending(R);
    details = { [FUNDER]: { isContract: true, proxy: "eip7702", txCount: 800 } };
    incoming = Object.fromEntries(R.slice(0, 3).map((r) => [r, [{ from: FUNDER, celo: 0.6 }]]));
    expect((await check(id)).body.flags[0]).toMatchObject({ kind: "shared_funder", funder: FUNDER });
  });

  it("caches Blockscout's answers in Redis, so reloading the page doesn't ask again", async () => {
    const id = pending(R);
    incoming = Object.fromEntries(R.slice(0, 3).map((r) => [r, [{ from: FUNDER, celo: 0.6 }]]));
    const first = await check(id);
    const asked = calls.length;
    expect(asked).toBeGreaterThan(0);
    expect([...strings.keys()].some((k) => k.startsWith("funding:v1:senders:"))).toBe(true);
    vi.resetModules();
    const second = await check(id);
    expect(calls.length).toBe(asked);
    expect(second.body.flags).toEqual(first.body.flags);
  });

  it("retries when Blockscout asks to slow down", async () => {
    const id = pending([R[0]]);
    rateLimitOnce.add(`https://celo.blockscout.com/api/v2/addresses/${R[0]}/internal-transactions?filter=to`);
    incoming = { [R[0]]: [{ from: FUNDER, celo: 0.6, kind: "internal" }] };
    const { body } = await check(id);
    expect(body.missing).toEqual([]);
    expect(JSON.parse(strings.get(`funding:v1:senders:${R[0]}`) as string).senders[FUNDER]).toMatchObject({ n: 1, celo: 0.6 });
  });

  it("a wallet that can't be read is listed as not checked, never as clean", async () => {
    const id = pending(R);
    unreadable = new Set([R[4]]);
    const { body } = await check(id);
    expect(body.missing).toEqual([R[4]]);
    expect(body.partial).toBe(true);
    expect(strings.has(`funding:v1:senders:${R[4]}`)).toBe(false); // a failure isn't cached
  });
});
