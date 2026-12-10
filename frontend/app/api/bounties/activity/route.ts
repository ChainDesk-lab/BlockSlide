/**
 * GET /api/bounties/activity?id=<bounty id>: a bounty's categories (Shoppers, Daily players, the daily
 * leaderboard), counted from on-chain game events inside the window (lib/bountyActivity*). Public: it's
 * on-chain data, and the page needs every player's row so each player can see their own progress.
 *
 * Team wallets never appear. Verification is today's while the bounty is live (provisional) and the
 * bounty's last block once it has ended (verifiedAtEnd). Until the scan has read the whole window,
 * `scan.complete` is false and the counts are a lower bound. Cached for 30 s.
 */
import { NextRequest, NextResponse } from "next/server";
import { computeCategories } from "../../../../src/lib/bountyCategoriesServer";
import type { PublicCategories } from "../../../../src/lib/bountyCategories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: PublicCategories }>();

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id") ?? "";
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return NextResponse.json(hit.value, { headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60" } });
  try {
    const value = (await computeCategories(id))?.categories;
    if (!value) return NextResponse.json({ error: "not_found" }, { status: 404 });
    cache.set(id, { at: Date.now(), value });
    return NextResponse.json(value, { headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60" } });
  } catch (err) {
    console.error(`[api/bounties/activity] ${id}:`, (err as Error).message);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
