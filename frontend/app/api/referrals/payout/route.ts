import { previewWritesGuard } from "../../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getRedis } from "../../_lib/redis";
import {
  MAX_PAID_REFERRALS, MIN_PAYOUT_REFERRALS, PAID_WINDOW_DAYS, REFERRAL_REWARD_G, REFERRAL_RULE_TEXT,
  REQUEST_EVERY_DAYS, RULES_VERSION, claimableInvitees, countByInviter, issuedAtIsFresh, normalizeAddress,
  payoutAmountG, payoutNotification, payoutRequestMessage, requestLimit, type PayoutRequest,
} from "../../../../src/lib/referrals";
import {
  allReferrals, claimedInvitees, payoutRequests, playedFn, progressFn, registryUsernames, releaseInvitees, reserveInvitees, savePayout,
  sessionLog, verificationOf, verifyWalletSignature, walletActivity, withInviterLock,
} from "../../../../src/lib/referralStore";
import { notifyOwner } from "../../../../src/lib/notify";

/**
 * POST /api/referrals/payout  { address, payTo, issuedAt, signature }
 *
 * A player asks to be paid for their referrals (rules in src/lib/referrals.ts): referrals that count
 * (GoodDollar-verified, and REFERRAL_MIN_GAMES games on REFERRAL_MIN_DAYS days from
 * REFERRAL_WAIT_HOURS after joining) and aren't in a pending or paid request, at REFERRAL_REWARD_G
 * each, from MIN_PAYOUT_REFERRALS of them. The player signs payoutRequestMessage, which names the
 * wallet to be paid, so nobody can request a payment for someone else's referrals or redirect it.
 *
 * Limits (requestLimit): one pending request at a time, one request every REQUEST_EVERY_DAYS days,
 * and at most MAX_PAID_REFERRALS paid referrals in PAID_WINDOW_DAYS days; a request takes the
 * oldest referrals that count, up to the room left. The request is saved under RULES_VERSION before
 * the owner is told (Telegram), then reviewed by hand, and may be refused.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL || "https://blockslide.app").replace(/\/+$/, "");
const fail = (status: number, error: string, message: string, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ error, message, ...extra }, { status, headers: NO_STORE });
const dateText = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";


async function POST_impl(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { address?: string; payTo?: string; issuedAt?: string; signature?: string };
  const address = normalizeAddress(body.address);
  const payTo = normalizeAddress(body.payTo);
  if (!address || typeof body.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.signature)) {
    return fail(400, "invalid request", "Something was missing from the request. Please try again.");
  }
  if (!payTo || /^0x0{40}$/.test(payTo)) return fail(400, "invalid payout wallet", "That payout wallet address isn't valid.");
  if (!issuedAtIsFresh(body.issuedAt, Date.now())) return fail(401, "expired", "That signature has expired. Please sign again.");

  let valid = false;
  try {
    valid = await verifyWalletSignature(address, payoutRequestMessage(address, payTo, body.issuedAt as string), body.signature as `0x${string}`);
  } catch (e) {
    console.warn("[payout] signature check failed:", e instanceof Error ? e.message : e);
    return fail(503, "unavailable", "Couldn't check your signature right now. Please try again shortly.");
  }
  if (!valid) return fail(401, "bad signature", "The signature didn't match your wallet.");

  const client = await getRedis();
  if (!client) return fail(503, "unavailable", "Payments can't be requested right now. Please try again shortly.");

  const outcome = await withInviterLock(client, address, async () => {
    const requests = await payoutRequests(client);
    if (requests.some((r) => r.inviter === address && r.status === "pending")) {
      return fail(409, "pending", "You already have a payment request waiting for review.");
    }
    const now = Date.now();
    const limit = requestLimit(address, requests, now);
    if (limit.blocked?.reason === "cooldown") {
      return fail(409, "too_soon",
        `You can request a payment once every ${REQUEST_EVERY_DAYS} days. You can request again from ${dateText(limit.blocked.until)}.`,
        { retryAt: limit.blocked.until });
    }
    if (limit.blocked?.reason === "cap") {
      return fail(409, "limit",
        `You can be paid for at most ${MAX_PAID_REFERRALS} referrals in ${PAID_WINDOW_DAYS} days. You can request again from ${dateText(limit.blocked.until)}.`,
        { retryAt: limit.blocked.until });
    }

    const records = await allReferrals(client);
    const [activity, log] = await Promise.all([walletActivity(), sessionLog()]);
    const played = playedFn(activity);
    if (!played) return fail(503, "unavailable", "Your referrals can't be checked right now. Please try again shortly.");
    const progress = progressFn(records, log, now);
    const qualified = (i: string) => progress(i).qualified === true;
    const invitees = Object.keys(records).filter((i) => records[i].referrer === address);
    const [v, claimed] = await Promise.all([verificationOf(invitees), claimedInvitees(client)]);
    const isVerified = (i: string) => v[i] === true;
    // Oldest referrals first, as many as the 30-day limit leaves room for.
    const claimable = claimableInvitees(invitees, qualified, isVerified, claimed).sort((a, b) => records[a].at - records[b].at);
    if (claimable.length < MIN_PAYOUT_REFERRALS) {
      const unknown = invitees.filter((i) => !claimed[i] && v[i] !== false && progress(i).qualified === null).length;
      return fail(409, "not_enough",
        `You need at least ${MIN_PAYOUT_REFERRALS} referrals that count before you can request a payment. You have ${claimable.length}. ${REFERRAL_RULE_TEXT}` +
        (unknown ? ` ${unknown} of your referrals can't be checked yet; please try again later.` : ""),
        { eligible: claimable.length, needed: MIN_PAYOUT_REFERRALS, unknown });
    }
    const included = claimable.slice(0, limit.room);

    const c = countByInviter(Object.fromEntries(invitees.map((i) => [i, records[i]])), played, isVerified, qualified).get(address);
    const req: PayoutRequest = {
      id: randomUUID(),
      inviter: address,
      payTo,
      invitees: included,
      count: included.length,
      amountG: payoutAmountG(included.length),
      rewardPerReferralG: REFERRAL_REWARD_G,
      status: "pending",
      createdAt: now,
      snapshot: { joined: c?.joined ?? 0, played: c?.played ?? 0, verified: c?.verified ?? 0, eligible: c?.eligible ?? 0 },
      rules: RULES_VERSION,
    };
    // Reserve the referrals before the request exists, so a request can never be saved (and later
    // paid) while its referrals still look unrequested; undo the reservation if the save fails.
    if (!(await reserveInvitees(client, included, req.id))) {
      return fail(409, "busy", "Some of these referrals were just included in another request. Please refresh and try again.");
    }
    try {
      await savePayout(client, req);
    } catch (e) {
      await releaseInvitees(client, included).catch(() => {});
      throw e;
    }
    return req;
  });

  if (outcome === "busy") return fail(409, "busy", "Your request is already being processed.");
  if (outcome instanceof NextResponse) return outcome;

  const name = (await registryUsernames(client, [address]))[address] ?? null;
  const notified = await notifyOwner(payoutNotification(outcome, name, SITE_URL));
  if (notified !== "sent") console.warn(`[payout] request ${outcome.id} saved; owner notification ${notified}`);

  return NextResponse.json({
    request: { id: outcome.id, count: outcome.count, amountG: outcome.amountG, payTo: outcome.payTo, createdAt: outcome.createdAt, status: outcome.status },
  }, { headers: NO_STORE });
}

export const POST = previewWritesGuard(POST_impl);
