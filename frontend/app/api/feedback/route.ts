import { previewWritesGuard } from "../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "../_lib/redis";
import { getVerifications } from "../_lib/verification";
import { FEEDBACK_CAMPAIGN } from "../../../src/config/campaigns";
import { checkAnswers, feedbackMessage, feedbackOpen, maxPeople, rewardFor } from "../../../src/lib/feedbackBounty";
import { issuedAtIsFresh, normalizeAddress } from "../../../src/lib/referrals";
import { verifyWalletSignature } from "../../../src/lib/referralStore";
import { getCampaignPayouts } from "../../../src/lib/campaignPayoutStore";
import { COUNT_KEY, RESPONSES_KEY } from "../../../src/lib/feedbackKeys";
import type { FeedbackRecord } from "../../../src/lib/feedbackApprove";

/**
 * The feedback bounty (config: src/config/campaigns.ts).
 *
 * GET  /api/feedback[?address=0x…]  campaign state: open, the questions, the pool left, the next reward, and
 *                                  this wallet's entry (status, place and reward once approved). No answers.
 * POST /api/feedback { address, issuedAt, signature, answers }
 *      one entry per wallet. The wallet signs feedbackMessage; it must be a verified GoodDollar player
 *      (isWhitelisted). The entry is pending until the team approves it. A place, and so the reward, is
 *      assigned at approval (src/lib/feedbackApprove.ts), so rejected entries take no place.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function GET(request: NextRequest) {
  const c = FEEDBACK_CAMPAIGN;
  const address = request.nextUrl.searchParams.get("address");
  const wallet = address ? normalizeAddress(address) : null;
  if (address && !wallet) return json({ error: "invalid address" }, 400);
  const client = await getRedis();
  const now = Date.now();
  const count = client ? Number((await client.get(COUNT_KEY)) ?? 0) : null;
  let mine: { status: string; place: number | null; rewardG: number; reason: string | null } | null = null;
  if (client && wallet) {
    const raw = await client.hGet(RESPONSES_KEY, wallet);
    if (raw) {
      const rec = JSON.parse(raw) as FeedbackRecord;
      let status: string = rec.status;
      if (rec.status === "approved" && rec.rewardG) {
        const [p] = await getCampaignPayouts(client, [`feedback:${wallet}`]);
        if (p?.status === "paid") status = "paid";
      }
      mine = { status, place: rec.place ?? null, rewardG: rec.rewardG ?? 0, reason: rec.status === "rejected" ? (rec.reason ?? null) : null };
    }
  }
  return json({
    open: feedbackOpen(c, now),
    startsAt: c.startsAt,
    endsAt: c.endsAt,
    poolG: c.poolG,
    questions: c.questions,
    count,
    rewardsLeft: count === null ? null : Math.max(0, maxPeople(c) - count),
    nextRewardG: count === null ? null : rewardFor(count + 1, c),
    submitted: client && wallet ? (await client.hExists(RESPONSES_KEY, wallet)) === true : null,
    mine,
  });
}

async function POST_impl(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { address?: string; issuedAt?: string; signature?: string; answers?: unknown };
  const address = normalizeAddress(body.address);
  if (!address || typeof body.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.signature)) {
    return json({ error: "invalid request" }, 400);
  }
  const now = Date.now();
  if (!issuedAtIsFresh(body.issuedAt, now)) {
    return json({ error: "expired", message: "That signature has expired. Please sign again." }, 401);
  }
  let valid = false;
  try {
    valid = await verifyWalletSignature(address, feedbackMessage(address, body.issuedAt as string), body.signature as `0x${string}`);
  } catch (e) {
    console.warn("[feedback] signature check failed:", e instanceof Error ? e.message : e);
    return json({ error: "unavailable", message: "Couldn't check the signature right now." }, 503);
  }
  if (!valid) return json({ error: "bad signature" }, 401);
  if (!feedbackOpen(FEEDBACK_CAMPAIGN, now)) return json({ error: "closed", message: "Feedback isn't open right now." }, 403);

  const checked = checkAnswers(FEEDBACK_CAMPAIGN.questions, body.answers);
  if (!checked.ok) return json({ error: "invalid answers", message: checked.error }, 400);

  const verified = (await getVerifications([address]))[address];
  if (verified === null || verified === undefined) {
    return json({ error: "unavailable", message: "Couldn't check your verification right now. Try again in a moment." }, 503);
  }
  if (!verified) return json({ error: "not verified", message: "Feedback is for verified GoodDollar players." }, 403);

  const client = await getRedis();
  if (!client) return json({ error: "unavailable" }, 503);

  // One entry per wallet: HSETNX claims the wallet's slot atomically, so requests that race can't both win.
  const rec: FeedbackRecord = { wallet: address, answers: checked.answers, submittedAt: new Date(now).toISOString(), status: "pending" };
  const claimed = await client.hSetNX(RESPONSES_KEY, address, JSON.stringify(rec));
  if (!claimed) return json({ error: "already sent", message: "You've already sent feedback. Thank you!" }, 409);
  return json({ ok: true, status: "pending" });
}

export const POST = previewWritesGuard(POST_impl);
