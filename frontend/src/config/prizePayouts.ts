/**
 * Where bounty prizes come from.
 *
 * Milestone rewards are paid by the game contract and counted from its RewardPaid events. Bounty
 * prizes are paid in G$ from the team's prize wallet, a Safe used for nothing else, so every G$
 * transfer out of it to a player is a prize. The server reads those transfers from Celo
 * (lib/prizeScan, /api/prizes); new prizes appear on their own once they are paid from this wallet.
 *
 * Prizes paid outside Celo can't be read from the chain, so they are recorded here by hand.
 */

/** The prize wallet (lowercase). Prizes paid from any other wallet are not counted. */
export const PRIZE_WALLET = "0x53c12c3f238f41a57282579ac659a1741375c773";

/** The prize wallet's first block on Celo; it holds no G$ before this, so the scan starts here. */
export const PRIZE_WALLET_FROM_BLOCK = 83_739_545n;

export interface OffChainPrizePayment {
  /** Bounty ids from config/bounties.ts. */
  bountyIds: string[];
  /** Total paid, in US dollars. */
  usd: number;
  /** How the winners were paid. */
  method: string;
  /** Where the proof of payment is. */
  evidence: string;
}

export const offChainPrizePayments: OffChainPrizePayment[] = [
  {
    bountyIds: ["bounty-1", "bounty-2", "bounty-3"],
    usd: 75,
    method: "Paid to the winners in naira",
    evidence: "The winners' payment receipts in the BlockSlide Telegram group",
  },
];

/** Total US dollars of prizes paid outside Celo. */
export const offChainPrizeUsd: number = offChainPrizePayments.reduce((sum, p) => sum + p.usd, 0);

/** Short label for the off-chain prizes, such as "$75 paid in naira for Bounties 1–3". */
export function offChainPrizeLabel(): string | null {
  if (offChainPrizePayments.length === 0) return null;
  const nums = offChainPrizePayments.flatMap((p) => p.bountyIds.map((id) => Number(id.replace(/\D/g, "")))).sort((a, b) => a - b);
  const contiguous = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  const which = nums.length === 1 ? `Bounty ${nums[0]}` : contiguous ? `Bounties ${nums[0]}–${nums[nums.length - 1]}` : `Bounties ${nums.join(", ")}`;
  return `$${offChainPrizeUsd.toLocaleString("en-US")} paid in naira for ${which}`;
}
