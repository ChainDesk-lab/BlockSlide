import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "../../_lib/redis";
import { adminFromRequest } from "../../../../src/lib/adminSession";
import { FEEDBACK_CAMPAIGN } from "../../../../src/config/campaigns";
import { csvLine } from "../../../../src/lib/feedbackBounty";
import { RESPONSES_KEY } from "../../../../src/lib/feedbackKeys";

/**
 * GET /api/admin/feedback[?format=csv]   every feedback submission with its answers, in place order (admins only).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

interface Row { wallet: string; answers: Record<string, string>; submittedAt: string; seq: number | null; rewardG: number }

export async function GET(request: NextRequest) {
  const client = await getRedis();
  if (!(await adminFromRequest(client, request.headers.get("authorization")))) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  if (!client) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });

  const raw = await client.hGetAll(RESPONSES_KEY);
  const rows: Row[] = Object.values(raw).map((v) => JSON.parse(v) as Row)
    .sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity) || a.submittedAt.localeCompare(b.submittedAt));

  if (request.nextUrl.searchParams.get("format") === "csv") {
    const ids = FEEDBACK_CAMPAIGN.questions.map((q) => q.id);
    const lines = [csvLine(["place", "wallet", "submitted_at", "reward_g", ...FEEDBACK_CAMPAIGN.questions.map((q) => q.label)])];
    for (const r of rows) lines.push(csvLine([r.seq ?? "", r.wallet, r.submittedAt, r.rewardG, ...ids.map((id) => r.answers[id] ?? "")]));
    return new NextResponse(lines.join("\n") + "\n", {
      headers: { ...NO_STORE, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="feedback.csv"' },
    });
  }
  return NextResponse.json({ questions: FEEDBACK_CAMPAIGN.questions, rows }, { headers: NO_STORE });
}
