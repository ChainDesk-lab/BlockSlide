/**
 * Payouts from the campaigns (feedback bounty, X campaign) and campus ambassadors. Nothing is sent automatically:
 * each approved entry becomes a pending payout (campus payouts are added by hand), the admin exports the unpaid
 * ones as a Safe batch CSV, and after the batch runs, marks them paid with its transaction hash (checked on chain,
 * lib/payoutVerify.checkBatchPayment). One batch can pay several recipients of any kind.
 */
import { getAddress } from "viem";

export type CampaignKind = "feedback" | "xcampaign" | "campus";

export const KIND_LABEL: Record<CampaignKind, string> = { feedback: "Feedback bounty", xcampaign: "X campaign", campus: "Campus ambassador" };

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
  /** Why it was paid (campus payouts; required there). */
  note?: string;
}

export const CAMPUS_NOTE_MAX = 200;
export const CAMPUS_AMOUNT_MAX_G = 10_000_000;

/**
 * A manual campus payout, checked before it is stored: a real wallet (stored lowercase), a whole number of G$
 * above zero (the Safe CSV takes whole G$), and a note saying what it's for.
 */
export function validateCampusPayout(input: { payTo: unknown; amountG: unknown; note: unknown }):
  { ok: true; payTo: string; amountG: number; note: string } | { ok: false; error: string } {
  let payTo: string;
  try {
    if (typeof input.payTo !== "string") throw new Error("not a string");
    payTo = getAddress(input.payTo.trim()).toLowerCase();
  } catch {
    return { ok: false, error: "Enter a valid wallet address (0x…)." };
  }
  const amountG = input.amountG;
  if (typeof amountG !== "number" || !Number.isInteger(amountG) || amountG <= 0 || amountG > CAMPUS_AMOUNT_MAX_G) {
    return { ok: false, error: `Enter a whole number of G$ from 1 to ${CAMPUS_AMOUNT_MAX_G.toLocaleString("en-US")}.` };
  }
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!note) return { ok: false, error: "Add a note saying what this payment is for." };
  if (note.length > CAMPUS_NOTE_MAX) return { ok: false, error: `The note can be at most ${CAMPUS_NOTE_MAX} characters.` };
  return { ok: true, payTo, amountG, note };
}

/** A new campus payout id: unique, and never reused by a feedback or X campaign entry. */
export function campusPayoutId(uuid: string): string {
  return `campus:${uuid}`;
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
