/**
 * GET /api/bounties/activity?id=<bounty id>: a bounty's categories (Shoppers, Daily players, the daily
 * leaderboard), counted from on-chain game events inside the window (lib/bountyActivity*). Public: it's
 * on-chain data, and the page needs every player's row so each player can see their own progress.
 *
 * Team wallets never appear. Verification is today's while the bounty is live (provisional) and the
 * bounty's last block once it has ended (verifiedAtEnd). Until the scan has read the whole window,
 * `scan.complete` is false and the counts are a lower bound.
 *
 * Never cached: a response is computed from the scan state on every request, so a count can't lag
 * behind the chain. There is no response cache here (no CDN s-maxage, no in-process copy): the reads
 * behind it are already cached where that is safe (block boundaries, GoodDollar checks for 5 min,
 * usernames for 10 min, and the scan's own progress, which only moves forward).
 */
import { NextRequest, NextResponse } from "next/server";
import { computeCategories } from "../../../../src/lib/bountyCategoriesServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
// A cold scan reads the chain in chunks within a time budget (bountyActivityChain); 120 s leaves room for the
// boundary lookups, the scan and the verification reads on a Pro plan.
export const maxDuration = 120;

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id") ?? "";
  const started = Date.now();
  try {
    const value = (await computeCategories(id))?.categories;
    if (!value) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    return NextResponse.json(value, { headers: NO_STORE });
  } catch (err) {
    // The 503 is what the page shows as "unavailable": this line says why, and how long the request ran.
    console.error(`[api/bounties/activity] ${id} unavailable after ${Date.now() - started} ms:`, (err as Error).name, (err as Error).message);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }
}
