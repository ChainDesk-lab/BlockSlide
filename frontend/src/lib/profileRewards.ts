/**
 * Rewards BlockSlide paid a wallet for campaign work (feedback bounty, X campaign, campus ambassador),
 * for the public profile. Read from the paid payout records only.
 *
 * These are not game earnings: they never enter XP, the streak, the leaderboard or the G$ earned figures.
 */
import { KIND_LABEL, type CampaignPayout } from "./campaignPayouts";

export interface ProfileReward {
  id: string;
  kind: CampaignPayout["kind"];
  label: string;
  /** Whole G$. */
  amountG: number;
  /** Paid time, ms since epoch. */
  paidAt: number;
  txHash: string;
}

export interface ProfileRewards {
  /** Newest first. */
  items: ProfileReward[];
  /** Whole G$ across all items. */
  totalG: number;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export const isWalletAddress = (s: string): boolean => ADDRESS.test(s);

/** Paid payouts sent to `address` (wallet case ignored). Pending payouts and other wallets' are left out. */
export function profileRewards(payouts: ReadonlyArray<CampaignPayout>, address: string): ProfileRewards {
  const who = address.toLowerCase();
  const items: ProfileReward[] = payouts
    .filter((p) => p.status === "paid" && !!p.txHash && p.payTo.toLowerCase() === who)
    .map((p) => ({
      id: p.id,
      kind: p.kind,
      label: KIND_LABEL[p.kind],
      amountG: p.amountG,
      paidAt: p.paidAt ?? p.createdAt,
      txHash: p.txHash as string,
    }))
    .sort((a, b) => b.paidAt - a.paidAt);
  return { items, totalG: items.reduce((sum, r) => sum + r.amountG, 0) };
}

export const celoscanTx = (hash: string): string => `https://celoscan.io/tx/${hash}`;
