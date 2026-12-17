import { describe, expect, it } from "vitest";
import { bounties } from "../config/bounties";

// Cross-checked against the Bounty 5 payout report (11 Dec 11:00Z to 16 Dec 11:00Z, 260,000 G$ total).
const b5 = bounties.find((b) => b.id === "bounty-5")!;

describe("Bounty 5 final winners", () => {
  it("are the five Top 5 places, in order, with the approved amounts", () => {
    expect(b5.confirmedWinners?.map((w) => w.place)).toEqual([1, 2, 3, 4, 5]);
    expect(b5.confirmedWinners?.map((w) => w.username)).toEqual(["denji", "xthehacker", "", "000", "1234"]);
    const prizes = b5.prizeTable!.map((p) => p.g);
    expect(prizes).toEqual([70_000, 45_000, 25_000, 15_000, 10_000]);
  });

  it("pay each Top 5 wallet exactly as the report does", () => {
    const addr = (place: number) => b5.confirmedWinners!.find((w) => w.place === place)!.address.toLowerCase();
    expect(addr(1)).toBe("0x95739c851b97f0b3e501635746ef407191b67fec");
    expect(addr(2)).toBe("0xf0cee28c693e945129fdb2c32c90ac567aa4f781");
    expect(addr(3)).toBe("0x5d8e8307e8cf0119b78c540a004b3ac0273a9d6f");
    expect(addr(4)).toBe("0x2287bb8c72a14955c86c107dcbb3e8b8a33056f4");
    expect(addr(5)).toBe("0x00c8279d4b7289b386b60b516151ad54c0cb26c7");
  });

  it("adds up to the report's per-wallet totals (denji 129,000; xthehacker 54,000; 0x5d8e 34,000; 000 24,000; 1234 19,000)", () => {
    const daily = 9_000;
    const shoppers = { denji: 50_000 };
    const totals = new Map<string, number>();
    const add = (wallet: string, g: number) => totals.set(wallet, (totals.get(wallet) ?? 0) + g);
    for (const w of b5.confirmedWinners!) add(w.address.toLowerCase(), b5.prizeTable!.find((p) => p.place === w.place)!.g!);
    for (const w of b5.confirmedWinners!) add(w.address.toLowerCase(), daily);
    add("0x95739c851b97f0b3e501635746ef407191b67fec", shoppers.denji);
    expect(totals.get("0x95739c851b97f0b3e501635746ef407191b67fec")).toBe(129_000);
    expect(totals.get("0xf0cee28c693e945129fdb2c32c90ac567aa4f781")).toBe(54_000);
    expect(totals.get("0x5d8e8307e8cf0119b78c540a004b3ac0273a9d6f")).toBe(34_000);
    expect(totals.get("0x2287bb8c72a14955c86c107dcbb3e8b8a33056f4")).toBe(24_000);
    expect(totals.get("0x00c8279d4b7289b386b60b516151ad54c0cb26c7")).toBe(19_000);
    const grand = [...totals.values()].reduce((a, b) => a + b, 0);
    expect(grand).toBe(260_000);
  });

  it("the categories add up: Top 5 165,000 + Shoppers 50,000 + Daily players 45,000", () => {
    expect(b5.prizeTable!.reduce((s, p) => s + (p.g ?? 0), 0)).toBe(165_000);
    expect(b5.categories!.shoppers!.poolG + b5.categories!.dailyPlayers!.poolG).toBe(95_000);
  });
});
