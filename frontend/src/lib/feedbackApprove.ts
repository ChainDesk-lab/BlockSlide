/**
 * Approving and rejecting feedback (server only). A place in the top-N, and so the reward, is assigned when an
 * entry is approved, under one Redis lock, so two approvals can't take the same place. A rejected entry takes no
 * place and no reward.
 */
import type { createClient } from "redis";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";
import { rewardFor } from "./feedbackBounty";
import { addCampaignPayout } from "./campaignPayoutStore";
import { withLock } from "./referralStore";
import { COUNT_KEY, RESPONSES_KEY } from "./feedbackKeys";

type Client = ReturnType<typeof createClient>;

export interface FeedbackRecord {
  wallet: string;
  answers: Record<string, string>;
  submittedAt: string;
  status: "pending" | "approved" | "rejected";
  /** Place in line (1-based), set at approval. */
  place?: number;
  rewardG?: number;
  reason?: string;
  decidedAt?: number;
  decidedBy?: string;
}

export const PLACES_LOCK = "feedback:places";

export type DecideResult =
  | { ok: true; status: "approved"; place: number; rewardG: number }
  | { ok: true; status: "rejected" }
  | { ok: false; error: "busy" | "not_found" | "not_pending" };

const readRecord = async (client: Client, wallet: string): Promise<FeedbackRecord | null> => {
  const raw = await client.hGet(RESPONSES_KEY, wallet);
  return raw ? (JSON.parse(raw) as FeedbackRecord) : null;
};

export async function approveFeedback(client: Client, wallet: string, decidedBy: string, now: number): Promise<DecideResult> {
  const out = await withLock(client, PLACES_LOCK, async (): Promise<DecideResult> => {
    const rec = await readRecord(client, wallet);
    if (!rec) return { ok: false, error: "not_found" };
    if (rec.status !== "pending") return { ok: false, error: "not_pending" };
    const place = Number(await client.get(COUNT_KEY) ?? 0) + 1;
    const rewardG = rewardFor(place, FEEDBACK_CAMPAIGN);
    await client.set(COUNT_KEY, String(place));
    await client.hSet(RESPONSES_KEY, wallet, JSON.stringify({ ...rec, status: "approved", place, rewardG, decidedAt: now, decidedBy }));
    if (rewardG > 0) {
      await addCampaignPayout(client, { id: `feedback:${wallet}`, kind: "feedback", payTo: wallet, amountG: rewardG, status: "pending", createdAt: now });
    }
    return { ok: true, status: "approved", place, rewardG };
  });
  return out === "busy" ? { ok: false, error: "busy" } : out;
}

export async function rejectFeedback(client: Client, wallet: string, reason: string, decidedBy: string, now: number): Promise<DecideResult> {
  const out = await withLock(client, PLACES_LOCK, async (): Promise<DecideResult> => {
    const rec = await readRecord(client, wallet);
    if (!rec) return { ok: false, error: "not_found" };
    if (rec.status !== "pending") return { ok: false, error: "not_pending" };
    await client.hSet(RESPONSES_KEY, wallet, JSON.stringify({ ...rec, status: "rejected", reason, decidedAt: now, decidedBy }));
    return { ok: true, status: "rejected" };
  });
  return out === "busy" ? { ok: false, error: "busy" } : out;
}
