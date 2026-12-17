import { describe, expect, it } from "vitest";
import { bounties } from "../config/bounties";
import { buildCategories, type CategoryInput } from "./bountyCategories";
import type { PlayerActivity } from "./bountyActivity";

const b5 = bounties.find((b) => b.id === "bounty-5")!;
const DENJI = "0x95739c851b97f0b3e501635746ef407191b67fec";
const XTH = "0xf0cee28c693e945129fdb2c32c90ac567aa4f781";
const WALLET_5D8E = "0x5d8e8307e8cf0119b78c540a004b3ac0273a9d6f";
const WALLET_000 = "0x2287bb8c72a14955c86c107dcbb3e8b8a33056f4";
const WALLET_1234 = "0x00c8279d4b7289b386b60b516151ad54c0cb26c7";
const DAY_STARTS = [0, 1, 2, 3, 4, 5].map((d) => Date.parse("2026-12-11T11:00:00Z") + d * 86_400_000);

const act = (id: string, purchases: number, playDays: number[]): PlayerActivity => ({
  id, purchases, playDays, xpByDay: playDays.map(() => 1n), firstXpBlockByDay: playDays.map(() => 1n),
});

function build(players: PlayerActivity[], status: "live" | "ended", today = 5): ReturnType<typeof buildCategories> {
  const input: CategoryInput = {
    id: b5.id,
    status,
    categories: b5.categories!,
    dayStarts: DAY_STARTS,
    today,
    now: Date.parse("2026-12-17T12:00:00Z"),
    players: new Map(players.map((p) => [p.id, p])),
    verified: new Map(players.map((p) => [p.id, true])),
    names: new Map(players.map((p) => [p.id, null])),
    isTeam: () => false,
    scanComplete: true,
  };
  return buildCategories(input);
}

describe("Bounty 5 confirmed categories (config)", () => {
  it("Shoppers: denji alone, 50,000 G$", () => {
    expect(b5.categories?.confirmed?.shoppers?.map((w) => w.username)).toEqual(["denji"]);
    expect(b5.categories?.confirmed?.shoppers?.[0].address.toLowerCase()).toBe(DENJI);
  });

  it("Daily players: the five wallets in the payout report, 9,000 G$ each (45,000 G$ in all)", () => {
    const winners = b5.categories!.confirmed!.dailyPlayers!;
    expect(winners.map((w) => w.address.toLowerCase())).toEqual([DENJI, XTH, WALLET_5D8E, WALLET_000, WALLET_1234]);
    expect(winners.map((w) => w.username)).toEqual(["denji", "xthehacker", "", "000", "1234"]);
    expect(winners.length * 9_000).toBe(45_000);
  });
});

describe("Bounty 5 pinned blocks (config)", () => {
  const pins = b5.pinnedBlocks!;
  const pinned = Object.entries(pins).map(([iso, n]) => ({ t: Date.parse(iso), n }));

  it("pins the window start and end and each day start, in order", () => {
    expect(pinned.map((p) => new Date(p.t).toISOString())).toEqual([
      "2026-12-11T11:00:00.000Z", "2026-12-12T11:00:00.000Z", "2026-12-13T11:00:00.000Z",
      "2026-12-14T11:00:00.000Z", "2026-12-15T11:00:00.000Z", "2026-12-16T11:00:00.000Z",
    ]);
    expect(pinned.map((p) => p.n)).toEqual([85086042, 85172442, 85258842, 85345242, 85431642, 85518042]);
  });

  it("every pinned instant is a bounty boundary (start, end, or a day start)", () => {
    const starts = new Set(DAY_STARTS);
    for (const p of pinned) expect(starts.has(p.t)).toBe(true);
    expect(pinned[0].t).toBe(Date.parse(b5.startTime));
    expect(pinned[pinned.length - 1].t).toBe(Date.parse(b5.endTime));
  });

  it("consecutive day pins are exactly 86,400 blocks apart (one-second blocks, as on Celo)", () => {
    for (let i = 1; i < pinned.length; i++) expect(pinned[i].n - pinned[i - 1].n).toBe(86_400);
  });
});

describe("Bounty 5 ended categories are final from the confirmed lists", () => {
  // Whatever the scan read, the ended page shows exactly the confirmed wallets.
  const scanned = [
    act(DENJI, 17, [1, 2, 3, 4, 5]),
    act(XTH, 10, [1, 2, 3, 4]),
    act(WALLET_5D8E, 0, [5]),
    act("0x9999999999999999999999999999999999999999", 12, [1, 2]),
  ];
  const ended = build(scanned, "ended");

  it("Shoppers show only the confirmed wallet, final, sharing 50,000 G$", () => {
    expect(ended.shoppers?.final).toBe(true);
    expect(ended.shoppers?.players.map((r) => r.id)).toEqual([DENJI]);
    expect(ended.shoppers?.qualifiers).toBe(1);
    expect(ended.shoppers?.shareG).toBe(50_000);
    expect(ended.shoppers?.players[0].qualified).toBe(true);
  });

  it("Daily players show the five confirmed wallets, final, each 9,000 G$", () => {
    expect(ended.dailyPlayers?.final).toBe(true);
    expect(ended.dailyPlayers?.players.map((r) => r.id)).toEqual([DENJI, XTH, WALLET_5D8E, WALLET_000, WALLET_1234]
      .map((w) => w.toLowerCase()));
    expect(ended.dailyPlayers?.qualifiers).toBe(5);
    expect(ended.dailyPlayers?.shareG).toBe(9_000);
    expect(ended.dailyPlayers?.players.every((r) => r.qualified)).toBe(true);
  });

  it("the scanned player who isn't confirmed is not listed as a winner", () => {
    const ids = [...(ended.dailyPlayers?.players ?? []), ...(ended.shoppers?.players ?? [])].map((r) => r.id);
    expect(ids).not.toContain("0x9999999999999999999999999999999999999999");
  });

  it("a live bounty still shows the scan (provisional), not the confirmed list", () => {
    const live = build(scanned, "live", 2);
    expect(live.shoppers?.final).toBe(false);
    expect(live.dailyPlayers?.final).toBe(false);
    expect(live.shoppers?.players.map((r) => r.id)).toContain("0x9999999999999999999999999999999999999999");
  });
});

describe("the live pins check", () => {
  // Runs only with LIVE_CHAIN_CHECK=1 (it reads Celo through Forno). Each pin must be the first block at or
  // after its instant: that block's timestamp is >= the instant, and the block before it is earlier.
  const live = process.env.LIVE_CHAIN_CHECK === "1" ? it : it.skip;
  live("each Bounty 5 pin matches the chain timestamps", async () => {
    const { createPublicClient, http } = await import("viem");
    const { celo } = await import("viem/chains");
    const pc = createPublicClient({ chain: celo, transport: http("https://forno.celo.org", { timeout: 30_000 }) });
    for (const [iso, n] of Object.entries(b5.pinnedBlocks!)) {
      const target = BigInt(Math.ceil(Date.parse(iso) / 1000));
      const at = await pc.getBlock({ blockNumber: BigInt(n) });
      const before = await pc.getBlock({ blockNumber: BigInt(n) - 1n });
      expect(at.timestamp >= target, `${iso} block ${n}`).toBe(true);
      expect(before.timestamp < target, `${iso} block ${n - 1}`).toBe(true);
    }
  }, 120_000);
});
