import { describe, expect, it } from "vitest";
import { bounties, isTeamWallet, TEAM_WALLETS } from "../config/bounties";
import { dayStarts, type PlayerActivity } from "./bountyActivity";
import { buildCategories, upcomingCategories, type CategoryInput } from "./bountyCategories";
import { gForUsd, parseCmcQuote } from "./gdPrice";

const B5 = bounties.find((b) => b.id === "bounty-5")!;
const STARTS = dayStarts(B5.startTime, B5.endTime, 24);
const w = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const TEAM = TEAM_WALLETS[1];

const player = (id: string, o: Partial<PlayerActivity> = {}): PlayerActivity => ({
  id, purchases: 0, playDays: [], xpByDay: [0n, 0n, 0n, 0n, 0n], firstXpBlockByDay: [null, null, null, null, null], ...o,
});

function input(players: PlayerActivity[], verified: Record<string, boolean | null>, o: Partial<CategoryInput> = {}): CategoryInput {
  return {
    id: "bounty-5", status: "live", categories: B5.categories!, dayStarts: STARTS, today: 4, now: STARTS[3] + 3_600_000,
    players: new Map(players.map((p) => [p.id, p])),
    verified: new Map(Object.entries(verified)),
    names: new Map([[w(1), "alice"]]),
    isTeam: isTeamWallet, scanComplete: true, ...o,
  };
}

describe("buildCategories", () => {
  const players = [
    player(w(1), { purchases: 15, playDays: [1, 2, 3, 4], xpByDay: [10n, 0n, 0n, 90n, 0n], firstXpBlockByDay: [1n, null, null, 400n, null] }),
    player(w(2), { purchases: 9, playDays: [1, 2, 4], xpByDay: [0n, 0n, 0n, 120n, 0n], firstXpBlockByDay: [null, null, null, 410n, null] }),
    player(w(3), { purchases: 20, playDays: [1, 2, 3, 4] }), // not verified
    player(TEAM, { purchases: 40, playDays: [1, 2, 3, 4], xpByDay: [0n, 0n, 0n, 999n, 0n], firstXpBlockByDay: [null, null, null, 1n, null] }),
  ];
  const verified = { [w(1)]: true, [w(2)]: true, [w(3)]: false };

  it("shoppers: progress for everyone who bought, qualifiers need 15 purchases and verification; team wallets never appear", () => {
    const c = buildCategories(input(players, verified));
    expect(c.shoppers?.players.map((r) => [r.id, r.purchases, r.qualified])).toEqual([[w(3), 20, false], [w(1), 15, true], [w(2), 9, false]]);
    expect(c.shoppers?.qualifiers).toBe(1);
    expect(c.shoppers?.shareUsd).toBe(6);
    expect(c.shoppers?.players.find((r) => r.id === w(1))?.username).toBe("alice");
    expect(JSON.stringify(c)).not.toContain(TEAM);
  });

  it("daily players: 4 consecutive real play days; a missed day breaks the run", () => {
    const c = buildCategories(input(players, verified));
    const row = (id: string) => c.dailyPlayers!.players.find((r) => r.id === id)!;
    expect(row(w(1))).toMatchObject({ currentRun: 4, bestRun: 4, days: [true, true, true, true], qualified: true });
    expect(row(w(2))).toMatchObject({ currentRun: 1, bestRun: 2, days: [true, true, false, true], qualified: false });
    expect(row(w(3))).toMatchObject({ bestRun: 4, qualified: false }); // unverified
    expect(c.dailyPlayers).toMatchObject({ consecutiveDays: 4, poolUsd: 5, qualifiers: 1, shareUsd: 5 });
  });

  it("daily boards: one per day so far, eligible players only, today's board isn't final", () => {
    const c = buildCategories(input(players, verified));
    expect(c.today).toBe(4);
    expect(c.nextResetAt).toBe("2026-12-15T11:00:00.000Z");
    expect(c.daily?.map((d) => [d.day, d.final, d.rows.map((r) => [r.rank, r.id, r.xp])])).toEqual([
      [1, true, [[1, w(1), "10"]]],
      [2, true, []],
      [3, true, []],
      [4, false, [[1, w(2), "120"], [2, w(1), "90"]]], // the team wallet's 999 is left out
    ]);
    expect(c.scan.provisional).toBe(true); // live
  });

  it("once ended: final when the scan and verification are complete; provisional otherwise", () => {
    const ended = buildCategories(input(players, verified, { status: "ended", today: 5 }));
    expect(ended.nextResetAt).toBeNull();
    expect(ended.scan).toEqual({ complete: true, verificationAvailable: true, provisional: false });
    expect(ended.daily?.every((d) => d.final)).toBe(true);
    const unread = buildCategories(input(players, { ...verified, [w(2)]: null }, { status: "ended", today: 5 }));
    expect(unread.scan.provisional).toBe(true);
    expect(unread.shoppers?.players.find((r) => r.id === w(2))?.qualified).toBe(false);
    const partial = buildCategories(input(players, verified, { status: "ended", today: 5, scanComplete: false }));
    expect(partial.scan.provisional).toBe(true);
  });

  it("before the start: the days and the first reset, no lists", () => {
    const u = upcomingCategories("bounty-5", STARTS);
    expect(u).toMatchObject({ status: "upcoming", today: null, nextResetAt: "2026-12-11T11:00:00.000Z" });
    expect(u.dayStarts).toHaveLength(6);
    expect(u.shoppers).toBeUndefined();
  });
});

describe("G$ price (CoinMarketCap)", () => {
  it("reads data[6961].quote.USD.price (object or array form) and rejects anything else", () => {
    expect(parseCmcQuote({ data: { "6961": { quote: { USD: { price: 0.000123 } } } } })).toBe(0.000123);
    expect(parseCmcQuote({ data: { "6961": [{ quote: { USD: { price: 0.0002 } } }] } })).toBe(0.0002);
    expect(parseCmcQuote({ data: { "6961": { quote: { USD: { price: "0.1" } } } } })).toBeNull();
    expect(parseCmcQuote({ data: { "6961": { quote: { USD: { price: 0 } } } } })).toBeNull();
    expect(parseCmcQuote({ status: { error_code: 1001 } })).toBeNull();
    expect(parseCmcQuote(null)).toBeNull();
  });
  it("converts dollars to whole G$", () => {
    expect(gForUsd(8, 0.0001)).toBe(80_000);
    expect(gForUsd(30, 0.000125)).toBe(240_000);
  });
});
