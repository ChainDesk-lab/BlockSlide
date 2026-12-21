/**
 * Cron target for challenge results (vercel.json, every 10 minutes): one bounded run of the server's scan of
 * Celo (src/lib/challengeScan.ts), so results are found even when nobody opens the challenge or a profile.
 * Auth: `Authorization: Bearer ${CRON_SECRET}`, as the other cron routes; refuses everything when
 * CRON_SECRET is unset (reads of a waiting challenge still run the scan then).
 */
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getChallengeRedis } from "../../../../src/lib/challengeStore";
import { celoScanChain, scanForResults } from "../../../../src/lib/challengeScan";
import { CHALLENGES_ENABLED, challengesOffResponse } from "../../../../src/lib/challengeFlag";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 60;

const BUDGET_MS = Number(process.env.CHALLENGE_SCAN_BUDGET_MS ?? 45_000);

function bearerMatches(header: string | null, secret: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7)), want = Buffer.from(secret);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function GET(req: Request) {
  if (!CHALLENGES_ENABLED) return challengesOffResponse();
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "cron_secret_unset" }, { status: 503 });
  if (!bearerMatches(req.headers.get("authorization"), secret)) return NextResponse.json({ error: "unauthorised" }, { status: 401 });

  const client = await getChallengeRedis();
  if (!client) return NextResponse.json({ error: "challenges_unavailable" }, { status: 503 });
  try {
    // No minimum interval for the cron itself; a run already in progress (lock) is reported as "busy".
    const report = await scanForResults(client, celoScanChain, { budgetMs: BUDGET_MS, minIntervalMs: 0 });
    if (report.recorded.length) console.info(`[challenges] cron scan recorded ${report.recorded.length} result(s): ${report.recorded.join(", ")}`);
    return NextResponse.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[challenges] cron scan failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "scan_failed" }, { status: 500 });
  }
}
