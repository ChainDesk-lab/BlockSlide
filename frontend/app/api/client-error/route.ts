import { previewWritesGuard } from "../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import { sanitizeClientError } from "../../../src/lib/clientError";

/**
 * POST /api/client-error: a submit or claim failure the player saw, as a short structured line
 * (Vercel logs, search "[client-error]"). Nothing is stored. Bodies are capped and every field is
 * validated, so the endpoint can't be used to write arbitrary text into the logs.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 2_048;

async function POST_impl(request: NextRequest) {
  const raw = (await request.text().catch(() => "")).slice(0, MAX_BODY);
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { /* not JSON */ }
  const report = sanitizeClientError(body);
  if (report) console.error("[client-error]", JSON.stringify(report));
  return new NextResponse(null, { status: report ? 204 : 400 });
}

export const POST = previewWritesGuard(POST_impl);
