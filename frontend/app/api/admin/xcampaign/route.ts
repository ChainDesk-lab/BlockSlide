import { previewWritesGuard } from "../../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "../../_lib/redis";
import { adminFromRequest, adminLabel } from "../../../../src/lib/adminSession";
import { X_CAMPAIGN } from "../../../../src/config/campaigns";
import { addCampaignPayout } from "../../../../src/lib/campaignPayoutStore";
import { getEntry, listEntries, releasePost, saveEntry } from "../../../../src/lib/xCampaignStore";
import { normalizeAddress } from "../../../../src/lib/referrals";
import { withLock } from "../../../../src/lib/referralStore";

/**
 * X campaign review (admins only; /admin/payouts).
 *
 * GET  /api/admin/xcampaign            every entry, oldest first.
 * POST /api/admin/xcampaign { wallet, decision: "approve" | "reject", reason? }
 *      approve: the entry is approved and a pending payout of the campaign reward is created (sent later from the
 *      Safe batch). reject: needs a reason the player sees; the post link is freed so the player can send again.
 *      Only a pending entry can be decided.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function GET(request: NextRequest) {
  const client = await getRedis();
  if (!(await adminFromRequest(client, request.headers.get("authorization")))) return json({ error: "unauthorized" }, 401);
  if (!client) return json({ error: "unavailable" }, 503);
  return json({ entries: await listEntries(client), rewardG: X_CAMPAIGN.rewardG });
}

async function POST_impl(request: NextRequest) {
  const client = await getRedis();
  const who = await adminFromRequest(client, request.headers.get("authorization"));
  if (!who) return json({ error: "unauthorized" }, 401);
  if (!client) return json({ error: "unavailable" }, 503);

  const body = (await request.json().catch(() => ({}))) as { wallet?: string; decision?: string; reason?: string };
  const wallet = normalizeAddress(body.wallet);
  if (!wallet) return json({ error: "invalid wallet" }, 400);
  if (body.decision !== "approve" && body.decision !== "reject") return json({ error: "decision must be approve or reject" }, 400);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (body.decision === "reject" && (!reason || reason.length > 200)) return json({ error: "Give a reason of up to 200 characters. The player sees it." }, 400);
  // Same per-wallet lock as the player submit: a decision and a replace cannot interleave.
  const result = await withLock(client, `xcampaign:${wallet}`, async () => {
    const entry = await getEntry(client, wallet);
    if (!entry) return json({ error: "not found" }, 404);
    if (entry.status !== "pending") return json({ error: "Only a pending entry can be decided." }, 409);
    const now = Date.now();
    if (body.decision === "approve") {
      await saveEntry(client, { ...entry, status: "approved", decidedAt: now, decidedBy: adminLabel(who) });
      await addCampaignPayout(client, { id: `xcampaign:${wallet}`, kind: "xcampaign", payTo: wallet, amountG: X_CAMPAIGN.rewardG, status: "pending", createdAt: now });
      return json({ ok: true, status: "approved" });
    }
    await saveEntry(client, { ...entry, status: "rejected", reason, decidedAt: now, decidedBy: adminLabel(who) });
    await releasePost(client, entry.statusId);
    return json({ ok: true, status: "rejected" });
  });
  if (result === "busy") return json({ error: "Another decision is being saved. Try again." }, 409);
  return result;
}

export const POST = previewWritesGuard(POST_impl);
