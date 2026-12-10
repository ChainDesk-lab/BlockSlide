/**
 * The game treasury, public (it is on-chain data): balance, G$ reserved for XP conversion claims, free G$,
 * the weekly pool and whether free G$ is below the alert line (TREASURY_ALERT_G, default 20,000 G$).
 * Used by the admin page's treasury warning. Cached for a minute at the edge.
 */
import { NextResponse } from "next/server";
import { alertThresholdWei, readTreasury, treasuryJson } from "../../../src/lib/treasury";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const reading = await readTreasury();
    return NextResponse.json(treasuryJson(reading, alertThresholdWei(), Date.now()), {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" },
    });
  } catch (e) {
    console.error("[treasury] read failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "treasury_unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
