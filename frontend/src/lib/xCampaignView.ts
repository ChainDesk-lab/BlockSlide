import type { getRedis } from "../../app/api/_lib/redis";
import { getCampaignPayouts } from "./campaignPayoutStore";
import type { XEntry } from "./xCampaignStore";

/** The player's view of their own entry. A payout that has been paid shows as "paid". */
export async function playerView(client: NonNullable<Awaited<ReturnType<typeof getRedis>>>, e: XEntry | null) {
  if (!e) return null;
  let status: "pending" | "approved" | "paid" | "rejected" = e.status;
  if (e.status === "approved") {
    const [p] = await getCampaignPayouts(client, [`xcampaign:${e.wallet}`]);
    if (p?.status === "paid") status = "paid";
  }
  return { status, postUrl: e.postUrl, reason: e.status === "rejected" ? (e.reason ?? null) : null };
}

