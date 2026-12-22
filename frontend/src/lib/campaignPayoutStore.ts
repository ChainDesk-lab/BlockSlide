/** Redis store for campaign payouts (server only). Items live in one hash, keyed by payout id. */
import type { createClient } from "redis";
import { type CampaignPayout, parseCampaignPayout } from "./campaignPayouts";

type Client = ReturnType<typeof createClient>;

export const PAYOUTS_KEY = "payouts:v2:items";

/** Adds a pending payout unless one with the same id exists (idempotent). True when it was added. */
export async function addCampaignPayout(client: Client, p: CampaignPayout): Promise<boolean> {
  return (await client.hSetNX(PAYOUTS_KEY, p.id, JSON.stringify(p))) === true;
}

export async function listCampaignPayouts(client: Client): Promise<CampaignPayout[]> {
  const raw = await client.hGetAll(PAYOUTS_KEY);
  return Object.values(raw).map(parseCampaignPayout).filter((p): p is CampaignPayout => !!p)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export async function getCampaignPayouts(client: Client, ids: string[]): Promise<Array<CampaignPayout | null>> {
  if (!ids.length) return [];
  const raw = await client.hmGet(PAYOUTS_KEY, ids);
  return raw.map(parseCampaignPayout);
}

export async function saveCampaignPayout(client: Client, p: CampaignPayout): Promise<void> {
  await client.hSet(PAYOUTS_KEY, p.id, JSON.stringify(p));
}
