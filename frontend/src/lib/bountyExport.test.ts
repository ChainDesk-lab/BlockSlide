import { describe, expect, it } from "vitest";
import { decodeFunctionData, parseAbi } from "viem";
import { bounties, isTeamWallet, TEAM_WALLETS } from "../config/bounties";
import type { PlayerActivity } from "./bountyActivity";
import { bountyFunderCandidates, bountyFundingFlags, csvCell, finalLists, toCsv, type ExportRow } from "./bountyExport";
import { G_DOLLAR, TEAM_SAFE, batchChecksum, gWeiForUsd, payoutBatch, payoutLines, type ApprovedExport } from "./bountyPayout";
import type { WalletFunding } from "./funding";

const B5 = bounties.find((b) => b.id === "bounty-5")!;
const w = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const TEAM = TEAM_WALLETS[0];
const p = (id: string, xp: number[], o: Partial<PlayerActivity> = {}): PlayerActivity => ({
  id, purchases: 0, playDays: [], xpByDay: xp.map(BigInt), firstXpBlockByDay: xp.map((x, i) => (x > 0 ? BigInt(100 * (i + 1)) : null)), ...o,
});

function lists() {
  const players = [
    p(w(1), [100, 100, 100, 100, 100], { purchases: 15, playDays: [1, 2, 3, 4, 5] }), // 500
    p(w(2), [400, 0, 0, 0, 0], { purchases: 20, playDays: [1, 2, 4, 5] }), // 400, run broken on day 3
    p(w(3), [0, 0, 0, 0, 450], { playDays: [2, 3, 4, 5] }), // 450
    p(w(4), [300, 0, 0, 0, 0]),
    p(w(5), [200, 0, 0, 0, 0]),
    p(w(6), [200, 0, 0, 0, 0]), // tie with 5 at the last place
    p(w(7), [9_999, 0, 0, 0, 0], { purchases: 30, playDays: [1, 2, 3, 4] }), // not verified at the end
    p(TEAM, [99_999, 0, 0, 0, 0], { purchases: 50, playDays: [1, 2, 3, 4, 5] }),
  ];
  const verified = new Map<string, boolean | null>(players.map((x) => [x.id, x.id !== w(7)]));
  return finalLists({
    players: new Map(players.map((x) => [x.id, x])), verified, names: new Map([[w(1), "=HYPERLINK(\"x\")"]]),
    isTeam: isTeamWallet, categories: B5.categories!, prizeTable: B5.prizeTable!, days: 5,
  });
}

describe("final lists", () => {
  const rows = lists();
  const of = (c: ExportRow["category"]) => rows.filter((r) => r.category === c);

  it("Top 5: XP in the window, verified at the end, no team wallets; ties at a prize place are marked", () => {
    expect(of("top5").map((r) => [r.place, r.wallet, r.xp, r.prizeUsd])).toEqual([
      [1, w(1), "500", 8], [2, w(3), "450", 5], [3, w(2), "400", 3], [4, w(4), "300", 2], [5, w(5), "200", 1],
    ]);
    expect(of("top5")[4].note).toMatch(/tie/);
    expect(of("top5")[0].note).toBe("");
  });

  it("Shoppers and Daily players: every qualifier with an equal share of the pool", () => {
    expect(of("shoppers").map((r) => [r.wallet, r.purchases, r.prizeUsd])).toEqual([[w(2), 20, 3], [w(1), 15, 3]]);
    expect(of("daily_players").map((r) => [r.wallet, r.bestRun, r.playDays, r.prizeUsd])).toEqual([[w(1), 5, "1 2 3 4 5", 2.5], [w(3), 4, "2 3 4 5", 2.5]]);
  });

  it("each day's top 3, recognition only", () => {
    expect(of("daily_top3").filter((r) => r.day === 1).map((r) => [r.place, r.wallet])).toEqual([[1, w(2)], [2, w(4)], [3, w(5)]]);
    expect(of("daily_top3").every((r) => r.prizeUsd === null)).toBe(true);
    expect(rows.some((r) => r.wallet === TEAM || r.wallet === w(7))).toBe(false);
  });

  it("CSV: header lines, quoting, and no formula injection from usernames", () => {
    const csv = toCsv(rows, ["Bounty 5 final lists"]);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("# Bounty 5 final lists");
    expect(lines[1]).toBe("category,day,place,wallet,username,xp,purchases,best_run,play_days,prize_usd,verified_at_end,note");
    expect(lines[2]).toBe(`top5,,1,${w(1)},"'=HYPERLINK(""x"")",500,,,,8,true,`);
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell(null)).toBe("");
  });
});

describe("shared-funder check", () => {
  const f = (address: string, senders: string[]): WalletFunding => ({
    address, complete: true, senders: Object.fromEntries(senders.map((s) => [s, { n: 1, celo: 0.1, first: "2026-12-01", last: "2026-12-01" }])),
  });
  const FUNDER = w(0xf1), FAUCET = w(0xfa), OTHER = w(0xf2);
  const funding: Record<string, WalletFunding | null> = {
    [w(1)]: f(w(1), [FUNDER, FAUCET, TEAM]),
    [w(2)]: f(w(2), [FUNDER, FAUCET, w(1)]),
    [w(3)]: f(w(3), [OTHER]),
    [TEAM]: f(TEAM, [OTHER]),
  };
  const team = [...TEAM_WALLETS];
  const flags = bountyFundingFlags({ qualifiers: [w(1), w(2), w(3)], team, funding, gasWallet: TEAM, infrastructure: (a) => a === FAUCET });

  it("flags a funder shared by two qualifiers, one shared with a team wallet, and direct CELO from a qualifier or the team", () => {
    expect(flags).toEqual([
      { kind: "shared_funder", funder: FUNDER, qualifiers: [w(1), w(2)], alsoFundedTeam: [] },
      { kind: "shared_with_team", funder: OTHER, qualifiers: [w(3)], team: [TEAM] },
      { kind: "funded_by_qualifier", from: w(1), qualifier: w(2), celo: 0.1, n: 1 },
      { kind: "funded_by_team", team: TEAM, qualifier: w(1), celo: 0.1, n: 1, gasTopUp: true },
    ]);
  });

  it("skips infrastructure (the faucet) and looks up only the senders that matter", () => {
    expect(flags.some((x) => "funder" in x && x.funder === FAUCET)).toBe(false);
    expect(bountyFunderCandidates([w(1), w(2), w(3)], team, funding, new Map([[FAUCET, "faucet"]]))).toEqual([FUNDER, OTHER].sort());
  });
});

describe("Safe payout file", () => {
  const approved = (o: Partial<ApprovedExport> = {}): ApprovedExport => ({
    bountyId: "bounty-5", final: true, toBlock: "1000", rows: lists(),
    approval: { approvedBy: "Team", approvedAt: "2026-12-16T15:00:00Z", usdPerG: 0.0001, priceSource: "CoinMarketCap, 16 Dec 2026" },
    ...o,
  });

  it("converts dollars to G$ exactly at the payout-day rate", () => {
    expect(gWeiForUsd(8, 0.0001)).toBe(80_000n * 10n ** 18n);
    expect(gWeiForUsd(2.5, 0.000125)).toBe(20_000n * 10n ** 18n);
    expect(gWeiForUsd(1.66, 0.0003)).toBe(5_533_333_333_333_333_333_333n); // rounded down
  });

  it("one G$ transfer per prize from the Safe, totalling $30 at most, with a valid Transaction Builder checksum", () => {
    const { lines, totalUsd, totalGWei } = payoutLines(B5, approved());
    expect(lines.map((l) => [l.category, l.wallet.toLowerCase(), l.usd])).toEqual([
      ["top5", w(1), 8], ["top5", w(3), 5], ["top5", w(2), 3], ["top5", w(4), 2], ["top5", w(5), 1],
      ["shoppers", w(2), 3], ["shoppers", w(1), 3], ["daily_players", w(1), 2.5], ["daily_players", w(3), 2.5],
    ]);
    expect(totalUsd).toBe(30);
    expect(totalGWei).toBe(300_000n * 10n ** 18n);
    const batch = payoutBatch(B5, approved(), lines, 1);
    expect(batch.chainId).toBe("42220");
    expect(batch.meta.createdFromSafeAddress).toBe(TEAM_SAFE);
    expect(batch.meta.checksum).toBe(batchChecksum(batch));
    expect(batch.transactions).toHaveLength(9);
    const first = batch.transactions[0];
    expect(first.to).toBe(G_DOLLAR);
    expect(first.value).toBe("0");
    const call = decodeFunctionData({ abi: parseAbi(["function transfer(address to, uint256 amount)"]), data: first.data as `0x${string}` });
    expect(call.args).toEqual([lines[0].wallet, 80_000n * 10n ** 18n]);
  });

  it("refuses provisional or unapproved lists, a missing price, team wallets and overpaid pools", () => {
    expect(() => payoutLines(B5, approved({ final: false }))).toThrow(/provisional/);
    expect(() => payoutLines(B5, approved({ approval: { ...approved().approval, approvedBy: "" } }))).toThrow(/approvedBy/);
    expect(() => payoutLines(B5, approved({ approval: { ...approved().approval, approvedAt: "2026-12-15T00:00:00Z" } }))).toThrow(/before the bounty ended/);
    expect(() => payoutLines(B5, approved({ approval: { ...approved().approval, usdPerG: undefined } }))).toThrow(/usdPerG/);
    expect(() => payoutLines(B5, approved({ bountyId: "bounty-4" }))).toThrow(/not bounty-5/);
    const rows = lists();
    expect(() => payoutLines(B5, approved({ rows: [...rows, { ...rows[5], wallet: TEAM }] }))).toThrow(/team wallet/);
    expect(() => payoutLines(B5, approved({ rows: [...rows, { ...rows[5], wallet: w(9) }] }))).toThrow(/more than its \$6 pool/);
    expect(() => payoutLines(B5, approved({ rows: rows.map((r, i) => (i === 0 ? { ...r, prizeUsd: 9 } : r)) }))).toThrow(/prize table/);
    expect(() => payoutLines(B5, approved({ rows: rows.map((r, i) => (i === 1 ? { ...r, verifiedAtEnd: null } : r)) }))).toThrow(/verified/);
  });
});
