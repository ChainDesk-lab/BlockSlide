import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "../_lib/redis";
import { getVerifications } from "../_lib/verification";
import { FEEDBACK_CAMPAIGN } from "../../../src/config/campaigns";
import { checkAnswers, feedbackMessage, feedbackOpen, maxPeople, rewardFor } from "../../../src/lib/feedbackBounty";
import { issuedAtIsFresh, normalizeAddress } from "../../../src/lib/referrals";
import { verifyWalletSignature } from "../../../src/lib/referralStore";
import { addCampaignPayout } from "../../../src/lib/campaignPayoutStore";
import { COUNT_KEY, RESPONSES_KEY } from "../../../src/lib/feedbackKeys";

/**
 * The feedback bounty (config: src/config/campaigns.ts).
 *
 * GET  /api/feedback[?address=0x…]  campaign state: open, the questions, pool left, the next reward, and
 *                                  whether this wallet has already sent feedback (no answers are returned).
 * POST /api/feedback { address, issuedAt, signature, answers }  one submission per wallet. The wallet signs
 *                                  feedbackMessage; it must be a verified GoodDollar player (isWhitelisted).
 *                                  Its reward is decided by its place in line, and creates a pending payout.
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
  const submitted = client && wallet ? (await client.hExists(RESPONSES_KEY, wallet)) === true : null;
  const cap = maxPeople(c);
  return json({
    open: feedbackOpen(c, now),
    startsAt: c.startsAt,
    endsAt: c.endsAt,
    poolG: c.poolG,
    questions: c.questions,
    count,
    rewardsLeft: count === null ? null : Math.max(0, cap - count),
    nextRewardG: count === null ? null : rewardFor(count + 1, c),
    submitted,
  });
}

export async function POST(request: NextRequest) {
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

  const checked = checkAnswers(FEEDBACK_CAMPAIGN, body.answers);
  if (!checked.ok) return json({ error: "invalid answers", message: checked.error }, 400);

  const verified = (await getVerifications([address]))[address];
  if (verified === null || verified === undefined) {
    return json({ error: "unavailable", message: "Couldn't check your verification right now. Try again in a moment." }, 503);
  }
  if (!verified) return json({ error: "not verified", message: "Feedback is for verified GoodDollar players." }, 403);

  const client = await getRedis();
  if (!client) return json({ error: "unavailable" }, 503);

  // The wallet's slot is claimed first (HSETNX), so one wallet can't submit twice even if requests race.
  const createdAt = new Date(now).toISOString();
  const claimed = await client.hSetNX(RESPONSES_KEY, address, JSON.stringify({ wallet: address, answers: checked.answers, submittedAt: createdAt, seq: null, rewardG: 0 }));
  if (!claimed) return json({ error: "already sent", message: "You've already sent feedback. Thank you!" }, 409);

  const seq = await client.incr(COUNT_KEY);
  const rewardG = rewardFor(seq, FEEDBACK_CAMPAIGN);
  await client.hSet(RESPONSES_KEY, address, JSON.stringify({ wallet: address, answers: checked.answers, submittedAt: createdAt, seq, rewardG }));
  if (rewardG > 0) {
    await addCampaignPayout(client, { id: `feedback:${address}`, kind: "feedback", payTo: address, amountG: rewardG, status: "pending", createdAt: now });
  }
  return json({ ok: true, rewardG, poolFinished: rewardG === 0 });
}
