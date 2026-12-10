import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bounties, getBountyStatus } from "../config/bounties";
import { toPublicBounty } from "./bountyStandings";
import { dayStarts } from "./bountyActivity";
import { buildCategories } from "./bountyCategories";
import type { PlayerActivity } from "./bountyActivity";
import { CategoryPrizes, CategoryRules, DailyLeaderboard, YourProgress } from "../components/BountyCategoryPanels";
import { BountyStandings } from "../components/BountyPanels";
import { confirmedStandings } from "./bountyStandings";

const raw = bounties.find((b) => b.id === "bounty-5")!;
const B5 = toPublicBounty(raw, 4, "live", { phase: "upcoming" });
const STARTS = dayStarts(raw.startTime, raw.endTime, 24);
const ISO = STARTS.map((t) => new Date(t).toISOString());
const w = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const ME = w(99);
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

function cats() {
  const players = new Map<string, PlayerActivity>();
  // Day 2 board: twelve players above me; day 1: three players.
  for (let i = 1; i <= 12; i++) {
    players.set(w(i), { id: w(i), purchases: 0, playDays: [1, 2], xpByDay: [BigInt(i * 10), BigInt(1000 + i), 0n, 0n, 0n], firstXpBlockByDay: [1n, 1n, null, null, null] });
  }
  players.set(ME, { id: ME, purchases: 9, playDays: [1, 2], xpByDay: [0n, 50n, 0n, 0n, 0n], firstXpBlockByDay: [null, 5n, null, null, null] });
  const verified = new Map([...players.keys()].map((k) => [k, true as boolean | null]));
  return buildCategories({
    id: "bounty-5", status: "live", categories: raw.categories!, dayStarts: STARTS, today: 2, now: STARTS[1] + 1000,
    players, verified, names: new Map([[w(12), "topdog"]]), isTeam: () => false, scanComplete: true,
  });
}

describe("Bounty 5 page panels", () => {
  it("is the live bounty on 11 Dec at 12:00 WAT and not at 11:59", () => {
    expect(getBountyStatus(raw, new Date("2026-12-11T10:59:59Z"))).toBe("upcoming");
    expect(getBountyStatus(raw, new Date("2026-12-11T11:00:00Z"))).toBe("live");
  });

  it("prizes: fixed G$ amounts, the shared pools and the 260,000 G$ total; no dollars or exchange rate", () => {
    const t = text(renderToStaticMarkup(createElement(CategoryPrizes, { bounty: B5 })));
    expect(t).toContain("Prize pool: 260,000 G$");
    expect(t).toContain("1st · Grand prize70,000 G$");
    expect(t).toContain("2nd by XP45,000 G$");
    expect(t).toContain("3rd by XP25,000 G$");
    expect(t).toContain("4th by XP15,000 G$");
    expect(t).toContain("5th by XP10,000 G$");
    expect(t).toContain("Shoppers (15+ purchases)50,000 G$ shared");
    expect(t).toContain("Daily players (4 days in a row)45,000 G$ shared");
    expect(t).not.toMatch(/(^|[^G])\$\d|USD|US dollar|CoinMarketCap|exchange rate|equivalent/);
  });

  it("rules: noon-to-noon days shown in WAT, ending 11:59", () => {
    const t = text(renderToStaticMarkup(createElement(CategoryRules, { bounty: B5, dayStarts: ISO })));
    expect(t).toContain("Day 1: 11 Dec, 12:00 → 12 Dec, 11:59 WAT");
    expect(t).toContain("Day 5: 15 Dec, 12:00 → 16 Dec, 11:59 WAT");
    expect(t).toContain("streak shields don't");
    expect(t).toContain("buying several items in one transaction counts as one");
    expect(t).toContain("Team and admin wallets are excluded from every category");
    expect(t).toContain("You can win in more than one category");
    expect(t).toContain("win 70,000 G$, 45,000 G$, 25,000 G$, 15,000 G$, 10,000 G$");
    expect(t).toContain("shares 50,000 G$ equally");
    expect(t).toContain("shares 45,000 G$ equally");
    expect(t).not.toMatch(/(^|[^G])\$\d|USD|US dollar|CoinMarketCap|exchange rate|equivalent/);
  });

  it("your progress: purchases, days in a row and today's XP and rank", () => {
    const t = text(renderToStaticMarkup(createElement(YourProgress, { cats: cats(), address: ME.toUpperCase().replace("0X", "0x"), bounty: B5 })));
    expect(t).toContain("9 / 15 purchases");
    expect(t).toContain("2 days in a row");
    expect(t).toContain("50 XP · #13 today");
    expect(text(renderToStaticMarkup(createElement(YourProgress, { cats: cats(), address: undefined, bounty: B5 })))).toContain("Sign in to see your progress");
  });

  it("today's board: top 10, my rank below it, a reset countdown, and yesterday's winners", () => {
    const html = renderToStaticMarkup(createElement(DailyLeaderboard, { cats: cats(), bounty: B5, address: ME, overall: null }));
    const t = text(html);
    expect(t).toContain("Today");
    expect(t).toContain("Bounty (overall)");
    expect(t).toContain("Day 2 of 5");
    expect(t).toContain("Resets in");
    expect(html).toMatch(/bounty-leaderboard__rank">#1<\/span>.{0,400}?topdog.{0,200}?1,012 XP/);
    expect((html.match(/bounty-leaderboard__rank">#/g) ?? []).length).toBe(11); // the top 10, then me
    expect(html).toMatch(/Your place today:.{0,300}?#13<\/span>.{0,600}?\(you\)/);
    expect(t).toContain("Yesterday's winners");
    expect(t).toContain("Day 1 · 11 Dec, 12:00 → 12 Dec, 11:59 WAT🥇 topdog 120 XP");
  });

  it("the overall standings show the fixed G$ prize for Bounty 5 and keep dollars for Bounty 4", () => {
    const rows = [{ id: w(1), username: "alice", firstSeen: 1, bountyXp: 900n }];
    const g = confirmedStandings(rows, [{ place: 1, address: w(1), username: "alice" }], raw.prizeTable);
    expect(g.phase === "final" && g.winners[0]).toMatchObject({ prizeG: 70_000, prizeUsd: null });
    const gText = text(renderToStaticMarkup(createElement(BountyStandings, { standings: g, bounty: B5 })));
    expect(gText).toContain("70,000 G$");
    expect(gText).not.toContain("equivalent");
    const b4 = bounties.find((b) => b.id === "bounty-4")!;
    const usd = confirmedStandings(rows, [{ place: 1, address: w(1), username: "alice" }], b4.prizeTable);
    expect(usd.phase === "final" && usd.winners[0]).toMatchObject({ prizeUsd: 10 });
    expect(usd.phase === "final" && "prizeG" in usd.winners[0]).toBe(false);
    expect(text(renderToStaticMarkup(createElement(BountyStandings, { standings: usd })))).toContain("$10 equivalent in G$");
  });
});
