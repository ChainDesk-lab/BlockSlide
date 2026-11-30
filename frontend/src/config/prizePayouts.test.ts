import { describe, expect, it } from "vitest";
import { bounties } from "./bounties";
import { prizePaidG, prizePaidToG, prizePayouts } from "./prizePayouts";

describe("bounty prize payouts", () => {
  it("every entry names a real bounty, a Celo tx hash and lowercase winner wallets", () => {
    const ids = new Set(bounties.map((b) => b.id));
    const hashes = new Set<string>();
    for (const p of prizePayouts) {
      expect(ids.has(p.bountyId)).toBe(true);
      expect(p.txHash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(hashes.has(p.txHash)).toBe(false);
      hashes.add(p.txHash);
      expect(Number.isNaN(Date.parse(p.paidAt))).toBe(false);
      for (const w of p.winners) {
        expect(w.address).toMatch(/^0x[0-9a-f]{40}$/);
        expect(Number.isInteger(w.amountG) && w.amountG > 0).toBe(true);
      }
    }
  });

  it("totals the Season 5 race prizes paid on Celo", () => {
    expect(prizePaidG).toBe(192_308);
  });

  it("credits each wallet only its own prizes, whatever the address case", () => {
    expect(prizePaidToG("0x00C8279D4B7289B386B60B516151AD54C0CB26C7")).toBe(87_413);
    expect(prizePaidToG("0xd8bc8bd910e2d0b260e34bd9cd0870a80e53d247")).toBe(61_189);
    expect(prizePaidToG("0xf0cee28c693e945129fdb2c32c90ac567aa4f781")).toBe(43_706);
    expect(prizePaidToG("0x0000000000000000000000000000000000000001")).toBe(0);
    expect(prizePaidToG(null)).toBe(0);
  });
});
