import { previewWritesGuard } from "../../_lib/previewGuard";
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "../../_lib/redis";
import { adminFromRequest, adminLabel } from "../../../../src/lib/adminSession";
import { campusPayoutId, safeCsv, TX_HASH_RE, validateCampusPayout, type CampaignPayout } from "../../../../src/lib/campaignPayouts";
import { addCampaignPayout, getCampaignPayouts, listCampaignPayouts, saveCampaignPayout } from "../../../../src/lib/campaignPayoutStore";
import { checkBatchPayment } from "../../../../src/lib/payoutVerify";

/**
 * Campaign payouts (feedback bounty, X campaign) on /admin/payouts. Admins only.
 *
 * GET  /api/admin/campaign-payouts[?status=pending|all][&format=safe-csv]
 *      pending by default. format=safe-csv is the Safe Transaction Builder file for the pending payouts.
 * POST /api/admin/campaign-payouts { txHash, ids }
 *      marks these pending payouts paid. The transaction must have succeeded and sent each one's G$ to its
 *      wallet (every receiver is checked; any shortfall is listed and nothing is marked).
 * POST /api/admin/campaign-payouts { action: "create", payTo, amountG, note }
 *      adds a pending campus ambassador payout (validated by validateCampusPayout). Nothing is sent here.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });
const MAX_BATCH = 500;

export async function GET(request: NextRequest) {
  const client = await getRedis();
  const who = await adminFromRequest(client, request.headers.get("authorization"));
  if (!who) return json({ error: "unauthorized" }, 401);
  if (!client) return json({ error: "unavailable" }, 503);

  const all = await listCampaignPayouts(client);
  const status = request.nextUrl.searchParams.get("status") === "all" ? "all" : "pending";
  const items = status === "pending" ? all.filter((p) => p.status === "pending") : all;
  if (request.nextUrl.searchParams.get("format") === "safe-csv") {
    return new NextResponse(safeCsv(items), {
      headers: { ...NO_STORE, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="campaign-payouts-safe.csv"' },
    });
  }
  return json({ items });
}

async function POST_impl(request: NextRequest) {
  const client = await getRedis();
  const who = await adminFromRequest(client, request.headers.get("authorization"));
  if (!who) return json({ error: "unauthorized" }, 401);
  if (!client) return json({ error: "unavailable" }, 503);

  const body = (await request.json().catch(() => ({}))) as { action?: unknown; txHash?: string; ids?: unknown; payTo?: unknown; amountG?: unknown; note?: unknown };
  if (body.action === "create") {
    const v = validateCampusPayout({ payTo: body.payTo, amountG: body.amountG, note: body.note });
    if (!v.ok) return json({ error: v.error }, 400);
    const item: CampaignPayout = { id: campusPayoutId(randomUUID()), kind: "campus", payTo: v.payTo, amountG: v.amountG, note: v.note, status: "pending", createdAt: Date.now() };
    await addCampaignPayout(client, item);
    return json({ ok: true, item });
  }
  if (typeof body.txHash !== "string" || !TX_HASH_RE.test(body.txHash)) return json({ error: "Enter the transaction hash (0x + 64 hex characters)." }, 400);
  if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > MAX_BATCH || !body.ids.every((i) => typeof i === "string")) {
    return json({ error: "Select the payouts to mark paid." }, 400);
  }
  const ids = [...new Set(body.ids as string[])];
  const found = await getCampaignPayouts(client, ids);
  const missing = ids.filter((_, i) => !found[i]);
  if (missing.length) return json({ error: "Some payouts don't exist.", missing }, 404);
  const notPending = (found as CampaignPayout[]).filter((p) => p.status !== "pending").map((p) => p.id);
  if (notPending.length) return json({ error: "Some payouts are already paid.", ids: notPending }, 409);

  const items = found as CampaignPayout[];
  let check;
  try {
    check = await checkBatchPayment(body.txHash as `0x${string}`, items.map((p) => ({ payTo: p.payTo, amountG: p.amountG })));
  } catch (e) {
    console.warn("[campaign-payouts] chain check failed:", e instanceof Error ? e.message : e);
    return json({ error: "Couldn't read that transaction from Celo right now. Try again in a moment." }, 503);
  }
  if (!check.ok) {
    if (check.reason === "not_found") return json({ error: "That transaction isn't on Celo yet. If you just sent it, wait a few seconds and try again." }, 409);
    if (check.reason === "failed") return json({ error: "That transaction failed on Celo, so no G$ was sent." }, 409);
    if (check.reason === "partial") {
      return json({
        error: "That transaction doesn't pay every selected payout in full.",
        failures: check.failures.map((f) => ({ payTo: f.payTo, amountG: f.amountG, paidG: Number(f.paidWei / 10n ** 18n) })),
      }, 409);
    }
    return json({ error: "Couldn't verify that transaction." }, 409);
  }

  const paidAt = Date.now();
  for (const p of items) {
    await saveCampaignPayout(client, { ...p, status: "paid", paidAt, txHash: body.txHash, decidedBy: adminLabel(who) });
  }
  return json({ ok: true, marked: items.length });
}

export const POST = previewWritesGuard(POST_impl);
