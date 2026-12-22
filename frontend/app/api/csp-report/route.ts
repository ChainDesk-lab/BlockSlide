import { previewWritesGuard } from "../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import { cspViolations } from "../../../src/lib/cspReport";

/**
 * POST /api/csp-report: where browsers send what the report-only Content-Security-Policy
 * (securityHeaders.mjs) would have blocked. Each violation is logged as one line (Vercel logs,
 * search "[csp-report]") so the policy can be corrected before it's enforced. Nothing is stored.
 * Reports are untrusted: the body is capped, and URLs are logged without query strings.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 16_384;

async function POST_impl(request: NextRequest) {
  const raw = (await request.text().catch(() => "")).slice(0, MAX_BODY);
  let report: unknown = null;
  try { report = JSON.parse(raw); } catch { /* not JSON: nothing to log */ }
  for (const v of cspViolations(report)) console.warn("[csp-report]", JSON.stringify(v));
  return new NextResponse(null, { status: 204 });
}

export const POST = previewWritesGuard(POST_impl);
