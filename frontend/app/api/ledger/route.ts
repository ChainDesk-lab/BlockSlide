/**
 * GET /api/ledger[?address=0x…]: G$ earned, spent and withdrawn (definitions: src/lib/ledger/config.ts).
 *
 * Totals (all time and since Season 5), a weekly series, and with `address` one player's figures.
 * Amounts are wei as decimal strings. Team wallets (config/admins.ts) are left out of totals and the
 * weekly series. `ubi` is reserved for the 5% UBI contribution and is null until it's counted.
 *
 * Like /api/stats, a stale read first advances the ledger by a bounded number of chunks under the
 * ledger lock; the cron (/api/ledger/refresh) does the bulk, including the backfill. Until the
 * backfill reaches the chain head, `complete` is false and `progress` says how far it got.
 */
import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { ADMIN_WALLETS } from "../../../src/config/admins";
import { allEntries, buildFeed } from "../../../src/lib/ledger/feed";
import { refreshLedger } from "../../../src/lib/ledger/refresh";
import { acquireLedgerLock, createLedgerIfMissing, getClient, loadLedger, releaseLedgerLock, sideEntries } from "../../../src/lib/ledger/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 60;

/** Refresh at most this often, whatever the traffic. */
const STALE_AFTER_MS = Number(process.env.LEDGER_STALE_AFTER_MS ?? 5 * 60_000);
/** A page load scans at most this many chunks (the cron does the backfill). */
const GET_MAX_CHUNKS = Number(process.env.LEDGER_GET_MAX_CHUNKS ?? 24);

const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const address = new URL(request.url).searchParams.get("address");
  if (address !== null && !isAddress(address, { strict: false })) {
    return NextResponse.json({ error: "bad_address" }, { status: 400, headers: noStore });
  }

  const redis = await getClient();
  if (!redis) return NextResponse.json({ error: "ledger_unavailable", message: "The stats store can't be reached right now" }, { status: 503, headers: noStore });

  let load = await loadLedger(redis);
  if (load.status === "missing") load = await createLedgerIfMissing(redis);
  if (load.status !== "ok") {
    return NextResponse.json({ error: `ledger_${load.status}`, message: "The stored ledger can't be read, so it is left untouched" }, { status: 503, headers: noStore });
  }

  let state = load.state;
  if (Date.now() - Date.parse(state.updatedAt) > STALE_AFTER_MS && (await acquireLedgerLock(redis, 60))) {
    try {
      const r = await refreshLedger(redis, 40_000, GET_MAX_CHUNKS);
      if (r.status === "scanned") state = r.state;
      else if (r.status === "failed") console.error("[ledger] refresh failed:", r.error);
    } catch (e) {
      console.error("[ledger] refresh threw:", (e as Error).message);
    } finally {
      await releaseLedgerLock(redis);
    }
  }

  const { referrals, withdrawals, payouts } = await sideEntries(redis);
  const feed = buildFeed(state, allEntries(state, referrals, withdrawals, payouts), new Set(ADMIN_WALLETS), address ?? undefined);
  return NextResponse.json(feed, { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } });
}
