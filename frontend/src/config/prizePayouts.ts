/**
 * Bounty prizes paid to players in G$, outside the game contract.
 *
 * Milestone rewards are paid by the game contract and counted from its RewardPaid events. Bounty
 * prizes are sent from a team wallet, so the chain logs the stats page reads never see them; they
 * are listed here instead. Add an entry only for a G$ transfer confirmed on Celo, with its
 * transaction hash, so every figure can be checked on a block explorer.
 */
export interface PrizePayout {
  /** Bounty id from config/bounties.ts. */
  bountyId: string;
  /** Celo transaction that paid the prizes. */
  txHash: `0x${string}`;
  /** ISO UTC time of the transaction. */
  paidAt: string;
  /** Whole G$ paid to each winner, by place. */
  winners: { place: number; username: string; amountG: number }[];
}

export const prizePayouts: PrizePayout[] = [
  {
    bountyId: "bounty-4",
    txHash: "0x04fb3c3df96ac26baf53691ff43b72de3a1944f69d928c75b06915e0c9f778c0",
    paidAt: "2026-11-28T15:46:00Z",
    winners: [
      { place: 1, username: "1234", amountG: 87_413 },
      { place: 2, username: "Boloooo", amountG: 61_189 },
      { place: 3, username: "xthehacker", amountG: 43_706 },
    ],
  },
];

/** Total G$ paid as bounty prizes. */
export const prizePaidG: number = prizePayouts.reduce(
  (sum, p) => sum + p.winners.reduce((s, w) => s + w.amountG, 0),
  0,
);
