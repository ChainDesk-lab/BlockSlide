import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "../../_lib/redis";
import { listCampaignPayouts } from "../../../../src/lib/campaignPayoutStore";
import { isWalletAddress, profileRewards } from "../../../../src/lib/profileRewards";

/**
 * GET /api/profile/rewards?address=0x…
 *
 * A wallet's paid campaign rewards (feedback bounty, X campaign, campus ambassador) for its public profile.
 * Read-only: nothing is written. Only the fields the profile shows are returned.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const address = request.nextUrl.searchParams.get("address") ?? "";
  if (!isWalletAddress(address)) {
    return NextResponse.json({ error: "bad address" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const client = await getRedis();
    // No store configured: say so, rather than report a wallet with no rewards.
    if (!client) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    const payouts = await listCampaignPayouts(client);
    return NextResponse.json(profileRewards(payouts, address), {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=60" },
    });
  } catch (e) {
    console.warn("[profile-rewards] read failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
