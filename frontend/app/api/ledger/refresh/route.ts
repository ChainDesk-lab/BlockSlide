/**
 * Cron target for the G$ ledger: one bounded catch-up (the backfill from the deployment block runs
 * through here, a few hundred chunks per call), then the referral payout and pending withdrawal
 * checks. Auth: `Authorization: Bearer ${CRON_SECRET}`; refuses everything when CRON_SECRET is unset.
 */
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { refreshLedger } from "../../../../src/lib/ledger/refresh";
import { acquireLedgerLock, getClient, releaseLedgerLock } from "../../../../src/lib/ledger/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 60;

const BUDGET_MS = Number(process.env.LEDGER_REFRESH_BUDGET_MS ?? 50_000);

function bearerMatches(header: string | null, secret: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7)), want = Buffer.from(secret);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "cron_secret_unset" }, { status: 503 });
  if (!bearerMatches(req.headers.get("authorization"), secret)) return NextResponse.json({ error: "unauthorised" }, { status: 401 });

  const redis = await getClient();
  if (!redis) return NextResponse.json({ error: "ledger_unavailable" }, { status: 503 });
  if (!(await acquireLedgerLock(redis, 90))) return NextResponse.json({ skipped: "locked" });
  try {
    const r = await refreshLedger(redis, BUDGET_MS);
    if (r.status === "not_loaded") return NextResponse.json({ error: `ledger_${r.load.status}` }, { status: 503 });
    if (r.status === "failed") return NextResponse.json({ error: r.error, checkpointBlock: r.state.checkpointBlock }, { status: 500 });
    const { state, head, scan, sweep, save, referrals, pending } = r;
    return NextResponse.json({
      head,
      checkpointBlock: state.checkpointBlock,
      blocksBehind: head - state.checkpointBlock,
      entries: Object.keys(state.entries).length,
      scan, sweep, save, referrals, pending,
      sweepCursor: state.sweep ?? null,
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  } finally {
    await releaseLedgerLock(redis);
  }
}
