import { describe, expect, it } from "vitest";
import { bounties } from "./bounties";
import { PRIZE_WALLET, PRIZE_WALLET_FROM_BLOCK, offChainPrizeLabel, offChainPrizePayments, offChainPrizeUsd } from "./prizePayouts";

describe("prize payout config", () => {
  it("names one lowercase prize wallet and its first block", () => {
    expect(PRIZE_WALLET).toMatch(/^0x[0-9a-f]{40}$/);
    expect(PRIZE_WALLET_FROM_BLOCK > 0n).toBe(true);
  });

  it("off-chain payments name real bounties and hold no wallet addresses", () => {
    const ids = new Set(bounties.map((b) => b.id));
    for (const p of offChainPrizePayments) {
      for (const id of p.bountyIds) expect(ids.has(id)).toBe(true);
      expect(p.usd > 0).toBe(true);
      expect(JSON.stringify(p)).not.toMatch(/0x[0-9a-fA-F]{40}/);
    }
  });

  it("records Bounties 1-3 as $75 paid in naira", () => {
    expect(offChainPrizeUsd).toBe(75);
    expect(offChainPrizeLabel()).toBe("$75 paid in naira for Bounties 1–3");
  });
});
