/**
 * GET /api/gd-price: the G$ price in US dollars from CoinMarketCap (lib/gdPrice), cached 10 minutes.
 * 503 { error: "not_configured" } without CMC_API_KEY; 503 { error: "unavailable" } if CoinMarketCap fails.
 */
import { NextResponse } from "next/server";
import { fetchGdPrice, type GdPrice } from "../../../src/lib/gdPrice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TTL_MS = 10 * 60_000;
let cached: { at: number; value: GdPrice } | null = null;

export async function GET() {
  if (cached && Date.now() - cached.at < TTL_MS) {
    return NextResponse.json(cached.value, { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=3600" } });
  }
  const p = await fetchGdPrice();
  if (p === "not_configured") return NextResponse.json({ error: "not_configured" }, { status: 503, headers: { "Cache-Control": "public, s-maxage=600" } });
  if (!p) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  cached = { at: Date.now(), value: p };
  return NextResponse.json(p, { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=3600" } });
}
