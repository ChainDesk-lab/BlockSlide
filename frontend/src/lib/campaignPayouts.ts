/**
 * Payouts from the campaigns (feedback bounty, X campaign). Nothing is sent automatically: each approved
 * entry becomes a pending payout, the admin exports the unpaid ones as a Safe batch CSV, and after the batch
 * runs, marks them paid with its transaction hash (checked on chain, lib/payoutVerify.checkBatchPayment).
 */
import { getAddress } from "viem";

export type CampaignKind = "feedback" | "xcampaign";

export const KIND_LABEL: Record<CampaignKind, string> = { feedback: "Feedback bounty", xcampaign: "X campaign" };

export interface CampaignPayout {
  /** Unique per entry, e.g. "feedback:0xabc…" or "xcampaign:<status id>". */
  id: string;
  kind: CampaignKind;
  /** Wallet that receives the G$, lowercase. */
  payTo: string;
  /** Whole G$. */
  amountG: number;
  status: "pending" | "paid";
  createdAt: number;
  paidAt?: number;
  txHash?: string;
  /** Admin who marked it paid. */
  decidedBy?: string;
}

/** G$ on Celo (the same token the shop and the referral payouts use). */
export const SAFE_G_TOKEN = "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A";

/** The Safe Transaction Builder CSV: one ERC-20 transfer per unpaid payout. Amounts are whole G$. */
export function safeCsv(items: CampaignPayout[]): string {
  const rows = items
    .filter((p) => p.status === "pending")
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((p) => `ERC20,${SAFE_G_TOKEN},${getAddress(p.payTo)},${p.amountG}`);
  return ["token_type,token_address,receiver,amount", ...rows].join("\n") + "\n";
}

export const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export function parseCampaignPayout(raw: string | undefined): CampaignPayout | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as CampaignPayout;
    return p && typeof p.id === "string" && typeof p.payTo === "string" ? p : null;
  } catch {
    return null;
  }
}
