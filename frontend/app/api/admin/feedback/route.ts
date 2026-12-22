import { previewWritesGuard } from "../../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "../../_lib/redis";
import { adminFromRequest, adminLabel } from "../../../../src/lib/adminSession";
import { FEEDBACK_CAMPAIGN } from "../../../../src/config/campaigns";
import { csvLine } from "../../../../src/lib/feedbackBounty";
import { RESPONSES_KEY } from "../../../../src/lib/feedbackKeys";
import { approveFeedback, rejectFeedback, type FeedbackRecord } from "../../../../src/lib/feedbackApprove";
import { normalizeAddress } from "../../../../src/lib/referrals";

/**
 * Feedback review (admins only; /admin/payouts).
 *
 * GET  /api/admin/feedback[?format=csv]   every entry with its answers, oldest first.
 * POST /api/admin/feedback { wallet, decision: "approve" | "reject", reason? }
 *      approve: takes the next place (and reward) and creates the pending payout. reject: no place, no reward;
 *      the reason is optional. Only a pending entry can be decided.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function GET(request: NextRequest) {
  const client = await getRedis();
  if (!(await adminFromRequest(client, request.headers.get("authorization")))) return json({ error: "unauthorized" }, 401);
  if (!client) return json({ error: "unavailable" }, 503);

  const raw = await client.hGetAll(RESPONSES_KEY);
  const rows = Object.values(raw).map((v) => JSON.parse(v) as FeedbackRecord)
    .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));

  if (request.nextUrl.searchParams.get("format") === "csv") {
    const ids = FEEDBACK_CAMPAIGN.questions.map((q) => q.id);
    const lines = [csvLine(["place", "wallet", "submitted_at", "status", "reward_g", "reason", ...FEEDBACK_CAMPAIGN.questions.map((q) => q.label)])];
    for (const r of rows) lines.push(csvLine([r.place ?? "", r.wallet, r.submittedAt, r.status, r.rewardG ?? "", r.reason ?? "", ...ids.map((id) => r.answers[id] ?? "")]));
    return new NextResponse(lines.join("\n") + "\n", {
      headers: { ...NO_STORE, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="feedback.csv"' },
    });
  }
  return json({ questions: FEEDBACK_CAMPAIGN.questions, rows });
}

async function POST_impl(request: NextRequest) {
  const client = await getRedis();
  const who = await adminFromRequest(client, request.headers.get("authorization"));
  if (!who) return json({ error: "unauthorized" }, 401);
  if (!client) return json({ error: "unavailable" }, 503);

  const body = (await request.json().catch(() => ({}))) as { wallet?: string; decision?: string; reason?: string };
  const wallet = normalizeAddress(body.wallet);
  if (!wallet) return json({ error: "invalid wallet" }, 400);
  const now = Date.now();
  const by = adminLabel(who);
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : "";
  const result = body.decision === "approve"
    ? await approveFeedback(client, wallet, by, now)
    : body.decision === "reject"
      ? await rejectFeedback(client, wallet, reason, by, now)
      : null;
  if (!result) return json({ error: "decision must be approve or reject" }, 400);
  if (!result.ok) {
    if (result.error === "not_found") return json({ error: "Not found." }, 404);
    if (result.error === "busy") return json({ error: "Another decision is being saved. Try again." }, 409);
    return json({ error: "Only a pending entry can be decided." }, 409);
  }
  return json(result);
}

export const POST = previewWritesGuard(POST_impl);
