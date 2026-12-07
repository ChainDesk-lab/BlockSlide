import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "../../../_lib/redis";
import { getPayout } from "../../../../../src/lib/referralStore";
import { adminFromRequest } from "../../../../../src/lib/adminSession";
import {
  SHARED_FUNDER_MIN, fundingFlags, infrastructureReason, knownInfrastructure, sharedFunderCandidates, type AddressInfo,
} from "../../../../../src/lib/funding";
import { addressInfoOf, fundingOf } from "../../../../../src/lib/fundingStore";

/**
 * GET /api/referrals/payouts/funding?id=<request id>   (admins only; the /admin/payouts page)
 *
 * Who sent CELO to a payment request's referrer and referrals (Blockscout, cached in Redis), and
 * the warnings that follow (lib/funding.ts): a funder shared by SHARED_FUNDER_MIN or more
 * referrals, a referral funded by the referrer, or a referral funded by another referral in the
 * same request. It only informs the admin's review; nothing is rejected automatically.
 *
 * Response: { id, checkedAt, flags, ignored, missing, incomplete, unreadFunders, partial }
 *  - ignored: funders shared by enough referrals that were left out as infrastructure, with why;
 *  - missing: wallets whose senders couldn't be read in time (not checked, not "clean");
 *  - incomplete: wallets with a longer history than was read, so older senders may be missing;
 *  - unreadFunders: shared funders whose type couldn't be read; they are flagged, not ignored;
 *  - partial: true when any of the three lists above is non-empty.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
/** Leaves room under maxDuration for Redis and the response; anything unread by then is reported as missing. */
const BUDGET_MS = 40_000;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function GET(request: NextRequest) {
  const client = await getRedis();
  if (!(await adminFromRequest(client, request.headers.get("authorization")))) return json({ error: "unauthorized" }, 401);
  if (!client) return json({ error: "unavailable" }, 503);

  const id = request.nextUrl.searchParams.get("id");
  const req = id ? await getPayout(client, id) : null;
  if (!req) return json({ error: "Request not found." }, 404);

  const deadline = Date.now() + BUDGET_MS;
  const referrer = req.inviter.toLowerCase();
  const referrals = [...new Set(req.invitees.map((a) => a.toLowerCase()))];
  const funding = await fundingOf(client, [referrer, ...referrals], deadline);

  const known = knownInfrastructure();
  const candidates = sharedFunderCandidates(referrer, referrals, funding, known);
  const infos: Record<string, AddressInfo | null> = candidates.length ? await addressInfoOf(client, candidates, deadline) : {};
  const looked = new Map(candidates.map((a) => [a, infos[a] ? infrastructureReason(infos[a] as AddressInfo) : null]));

  // Known infrastructure that funded enough referrals to matter is listed, so the admin sees it was
  // considered and left out, not missed.
  const ignored: Array<{ address: string; reason: string; referrals: number }> = [];
  const knownCounts = new Map<string, number>();
  for (const r of referrals) {
    for (const from of Object.keys(funding[r]?.senders ?? {})) if (known.has(from)) knownCounts.set(from, (knownCounts.get(from) ?? 0) + 1);
  }
  for (const [address, n] of knownCounts) if (n >= SHARED_FUNDER_MIN) ignored.push({ address, reason: known.get(address) as string, referrals: n });
  for (const [address, reason] of looked) {
    if (reason) ignored.push({ address, reason, referrals: referrals.filter((r) => address in (funding[r]?.senders ?? {})).length });
  }

  const flags = fundingFlags({ referrer, referrals, funding, infrastructure: (a) => known.has(a) || Boolean(looked.get(a)) });
  const missing = Object.keys(funding).filter((a) => funding[a] === null);
  const incomplete = Object.keys(funding).filter((a) => funding[a] && !funding[a]?.complete);
  const unreadFunders = candidates.filter((a) => !infos[a]);

  return json({
    id: req.id,
    checkedAt: Date.now(),
    flags,
    ignored: ignored.sort((a, b) => b.referrals - a.referrals || a.address.localeCompare(b.address)),
    missing,
    incomplete,
    unreadFunders,
    partial: missing.length > 0 || incomplete.length > 0 || unreadFunders.length > 0,
  });
}
