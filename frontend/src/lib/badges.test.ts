/**
 * Profile Badges section (docs/design/ACHIEVEMENT_BADGES.md): each tile's state, the proof checks that decide
 * whether a list badge's claim is offered, the card's markup, the list builders' selection rules, and the
 * files wallets and explorers read.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { concat, keccak256, zeroHash, type Hex } from "viem";
import { BADGES, BADGE_GROUPS, badgeTiles, claimErrorMessage, claimKey, type BadgeReads } from "./badges";
import {
  claimableProof, claimableUbiProof, parseRaceProofFile, parseUbiProofFile, proofReachesRoot, raceBadgeId, raceLeaf, ubiContributorLeaf,
} from "./badgeProof";
import { agreedReads, paidWinnersCheck, raceBadgeList, teamWallets, ubiContributorList, type UbiContributionLog } from "./badgeLists";
import type { StandingRow } from "./bountyStandings";
import { BadgesCard } from "../components/BadgesCard";
import { BADGES_ADDRESS } from "./constants";
import { BADGE_RACES, RACE_BADGE_SIZE, UBI_CONTRIBUTIONS_FROM_BLOCK, UBI_LIST_PATH } from "../config/badges";

const A = "0x00C8279d4B7289b386b60B516151aD54c0cb26C7";
const B = "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247";
const C = "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4";
const pair = (x: Hex, y: Hex) => (BigInt(x) < BigInt(y) ? keccak256(concat([x, y])) : keccak256(concat([y, x])));

const none = { 1: false, 2: false, 3: false, 4: false, 5: false, 6: false, 7: false } as const;
const reads = (over: Partial<BadgeReads> = {}): BadgeReads => ({
  held: { ...none, 8: false },
  eligible: { ...none },
  bestTile: 1024,
  streak: 2,
  ubiProof: null,
  races: [],
  ...over,
});
const stateOf = (tiles: ReturnType<typeof badgeTiles>, key: string) => tiles.find((t) => t.def.key === key)!.state;

describe("Badges: race proofs match the contract", () => {
  it("the leaf is the contract's raceLeaf (vector from Foundry's cast, not viem)", () => {
    // cast keccak $(cast keccak $(cast abi-encode "f(address,uint32)" 0x00C8…26C7 4))
    expect(raceLeaf(4, A)).toBe("0x606b9f7cf50bf2f3910aa92957a52764ddc88496deefa0dad88838ea166be769");
    expect(raceBadgeId(4)).toBe(1004);
  });

  it("accepts the tree test/BlockSlideBadges.ts builds with the list script and claims on the contract", () => {
    const root = "0xcfbd7e35a0ce956b32c0f604d60e566e68f4c0b6d209dcefb62625897f94550a";
    const proofOfA: Hex[] = [
      "0x83c62c29d061ff8c09874b6ea8b0afbeb1353b56ede3d676ddb081d3c0ba3158",
      "0xaacba7b6d4f6dca16a6bd4ae425d672a386c5018e44b8a410d8e3fdc38e0f089",
    ];
    expect(proofReachesRoot(4, A, proofOfA, root)).toBe(true);
    expect(proofReachesRoot(4, B, proofOfA, root)).toBe(false);
  });

  const leafA = raceLeaf(4, A);
  const leafB = raceLeaf(4, B);
  const root = pair(leafA, leafB);
  const file = { raceId: 4, badgeId: 1004, title: "Season 5 Leaderboard Race", root, proofs: { [A]: [leafB], [B]: [leafA] } };

  it("a listed wallet's proof is offered only when the file's root is the one on-chain", () => {
    const parsed = parseRaceProofFile(file, 4)!;
    expect(parsed).not.toBeNull();
    expect(claimableProof(parsed, A, root)).toEqual([leafB]);
    expect(claimableProof(parsed, B.toLowerCase(), root.toUpperCase().replace("0X", "0x") as Hex)).toEqual([leafA]);
    expect(claimableProof(parsed, C, root)).toBeNull(); // not listed
    expect(claimableProof(parsed, A, zeroHash)).toBeNull(); // race closed / root not set
    expect(claimableProof(parsed, A, undefined)).toBeNull();
    expect(claimableProof(parsed, A, pair(leafA, raceLeaf(4, C)))).toBeNull(); // the Safe set a different list
  });

  it("a proof doesn't carry over to another race or another wallet", () => {
    expect(proofReachesRoot(5, A, [leafB], root)).toBe(false);
    expect(proofReachesRoot(4, C, [leafB], root)).toBe(false);
    const bad = parseRaceProofFile({ ...file, proofs: { [A]: [leafA] } }, 4)!;
    expect(claimableProof(bad, A, root)).toBeNull();
  });

  it("malformed or mismatched files are refused", () => {
    expect(parseRaceProofFile(null, 4)).toBeNull();
    expect(parseRaceProofFile({ ...file, raceId: 5 }, 4)).toBeNull();
    expect(parseRaceProofFile({ ...file, badgeId: 1005 }, 4)).toBeNull();
    expect(parseRaceProofFile({ ...file, root: "0x1234" }, 4)).toBeNull();
    expect(parseRaceProofFile({ ...file, proofs: { "0xnope": [leafA] } }, 4)).toBeNull();
    expect(parseRaceProofFile({ ...file, proofs: { [A]: ["0x12"] } }, 4)).toBeNull();
    expect(parseRaceProofFile({ ...file, proofs: [] }, 4)).toBeNull();
  });
});

describe("Badges: UBI contributor proofs match the contract", () => {
  it("the leaf is the contract's ubiContributorLeaf (vector from Foundry's cast, not viem)", () => {
    // cast keccak $(cast keccak $(cast abi-encode "f(address)" 0x00C8…26C7))
    expect(ubiContributorLeaf(A)).toBe("0x7db8b9ea01e10dee01acf4d09a6ece5e135de34f8b03d9b047381b84c354f443");
    expect(ubiContributorLeaf(A)).not.toBe(raceLeaf(8, A));
  });

  const pinnedRoot = "0xd03b95f4e51046c1d01912fcd0503b3f4025c74a0f751632ea9dd6a09be9c3b1" as Hex;
  const pinnedProofOfA: Hex[] = [
    "0xab77de65df3bf770b6ebe3c1e3170adf75a56efbf100b2fb6f71a90a1e3558c0",
    "0x95de167aca4c5d7d32b79306f3b4260731350228e4d1b75f6b8a381c0bdafabf",
  ];
  const file = { badgeId: 8, root: pinnedRoot, listedThroughBlock: 84_941_000, proofs: { [A]: pinnedProofOfA } };

  it("accepts the tree test/BlockSlideBadges.ts builds and claims on the contract, only against the on-chain root", () => {
    const parsed = parseUbiProofFile(file)!;
    expect(parsed).not.toBeNull();
    expect(claimableUbiProof(parsed, A, pinnedRoot)).toEqual(pinnedProofOfA);
    expect(claimableUbiProof(parsed, A.toLowerCase(), pinnedRoot)).toEqual(pinnedProofOfA);
    expect(claimableUbiProof(parsed, B, pinnedRoot)).toBeNull(); // not in the file
    expect(claimableUbiProof(parsed, A, zeroHash)).toBeNull(); // claims closed / root not set
    expect(claimableUbiProof(parsed, A, null)).toBeNull();
    expect(claimableUbiProof(parsed, A, raceLeaf(4, A))).toBeNull(); // the Safe set another list
    // A file whose proof doesn't reach its own root offers nothing.
    expect(claimableUbiProof(parseUbiProofFile({ ...file, proofs: { [A]: [pinnedProofOfA[0]] } })!, A, pinnedRoot)).toBeNull();
  });

  it("a race proof file is never read as a contributor file, and malformed files are refused", () => {
    expect(parseUbiProofFile({ raceId: 8, badgeId: 1008, title: "x", root: pinnedRoot, proofs: {} })).toBeNull();
    expect(parseUbiProofFile({ ...file, badgeId: 4 })).toBeNull();
    expect(parseUbiProofFile({ ...file, root: "0x12" })).toBeNull();
    expect(parseUbiProofFile({ ...file, proofs: { [A]: ["0x12"] } })).toBeNull();
    expect(parseUbiProofFile(undefined)).toBeNull();
  });
});

describe("Badges: tile states", () => {
  it("nine tiles in three groups, ids 1–8 then the race tile", () => {
    expect(BADGES.map((b) => b.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, null]);
    expect(BADGE_GROUPS.map((g) => g.key)).toEqual(["tiles", "streaks", "community"]);
    expect(BADGES.filter((b) => b.group === "tiles").map((b) => b.key)).toEqual(["firstGame", "reached512", "reached1024", "first2048"]);
    expect(BADGES.filter((b) => b.group === "streaks").map((b) => b.key)).toEqual(["streak3", "streak7", "streak30"]);
  });

  it("loading and unreadable states never show a claim or a progress number", () => {
    expect(badgeTiles("loading", true).every((t) => t.state.kind === "loading")).toBe(true);
    expect(badgeTiles("error", true).every((t) => t.state.kind === "unavailable")).toBe(true);
  });

  it("own profile: eligible is claimable, held is earned, the rest shows progress toward its own target", () => {
    const tiles = badgeTiles(reads({ eligible: { ...none, 1: true, 2: true, 3: true }, bestTile: 1024, streak: 2 }), true);
    expect(stateOf(tiles, "firstGame")).toEqual({ kind: "claimable", target: { type: "badge", badgeId: 1 } });
    expect(stateOf(tiles, "reached512")).toEqual({ kind: "claimable", target: { type: "badge", badgeId: 2 } });
    expect(stateOf(tiles, "reached1024")).toEqual({ kind: "claimable", target: { type: "badge", badgeId: 3 } });
    expect(stateOf(tiles, "first2048")).toEqual({ kind: "locked", progress: "Best tile 1,024 of 2,048" });
    expect(stateOf(tiles, "streak3")).toEqual({ kind: "locked", progress: "Current streak 2 of 3 days" });
    expect(stateOf(tiles, "streak7")).toEqual({ kind: "locked", progress: "Current streak 2 of 7 days" });
    expect(stateOf(tiles, "streak30")).toEqual({ kind: "locked", progress: "Current streak 2 of 30 days" });
    expect(stateOf(tiles, "race")).toEqual({ kind: "locked", progress: "Finish in the top 10 of a Leaderboard Race" });

    const fresh = badgeTiles(reads({ bestTile: 0, streak: 0 }), true);
    expect(stateOf(fresh, "firstGame")).toEqual({ kind: "locked", progress: "Finish your first game" });
    expect(stateOf(fresh, "reached512")).toEqual({ kind: "locked", progress: "Reach the 512 tile" });
    expect(stateOf(badgeTiles(reads({ bestTile: 256 }), true), "reached512")).toEqual({ kind: "locked", progress: "Best tile 256 of 512" });

    const after = badgeTiles(reads({ held: { ...none, 1: true, 5: true, 8: false }, eligible: { ...none, 1: true, 5: true } }), true);
    expect(stateOf(after, "firstGame")).toEqual({ kind: "earned" });
    expect(stateOf(after, "streak3")).toEqual({ kind: "earned" });
  });

  it("UBI tile: claimable only with a proof valid on-chain; earned once held; otherwise says how to earn it", () => {
    const proof = [zeroHash];
    expect(stateOf(badgeTiles(reads({ ubiProof: proof }), true), "ubi")).toEqual({ kind: "claimable", target: { type: "ubi", proof } });
    expect(stateOf(badgeTiles(reads({ held: { ...none, 8: true }, ubiProof: proof }), true), "ubi")).toEqual({ kind: "earned" });
    const locked = stateOf(badgeTiles(reads(), true), "ubi");
    expect(locked.kind).toBe("locked");
    expect((locked as { progress: string }).progress).toMatch(/Shop.*5% goes to GoodDollar UBI/);
    expect(stateOf(badgeTiles(reads({ ubiProof: proof }), false), "ubi")).toEqual({ kind: "locked", progress: "Not earned yet" });
  });

  it("someone else's profile: earned or not earned yet, never a claim or their progress", () => {
    const tiles = badgeTiles(reads({ held: { ...none, 6: true, 8: false }, eligible: { ...none, 1: true, 6: true } }), false);
    expect(stateOf(tiles, "firstGame")).toEqual({ kind: "locked", progress: "Not earned yet" });
    expect(stateOf(tiles, "streak7")).toEqual({ kind: "earned" });
    expect(tiles.some((t) => t.state.kind === "claimable")).toBe(false);
  });

  it("race tile: offers an open race's claim, else lists the races earned", () => {
    const proof = [zeroHash];
    const r = (raceId: number, title: string, held: boolean, p: Hex[] | null) => ({ raceId, title, held, proof: p });
    expect(stateOf(badgeTiles(reads({ races: [r(4, "Season 5", false, proof)] }), true), "race"))
      .toEqual({ kind: "claimable", target: { type: "race", raceId: 4, proof }, detail: "Season 5" });
    expect(stateOf(badgeTiles(reads({ races: [r(4, "Season 5", true, proof)] }), true), "race")).toEqual({ kind: "earned", detail: "Season 5" });
    expect(stateOf(badgeTiles(reads({ races: [r(4, "Season 5", true, null), r(6, "Season 6", true, null)] }), false), "race"))
      .toEqual({ kind: "earned", detail: "2 races: Season 5, Season 6" });
    expect(stateOf(badgeTiles(reads({ races: [r(4, "Season 5", true, null), r(6, "Season 6", false, proof)] }), true), "race").kind).toBe("claimable");
    expect(stateOf(badgeTiles(reads({ races: [r(4, "Season 5", false, proof)] }), false), "race")).toEqual({ kind: "locked", progress: "Not earned yet" });
  });

  it("claim errors are worded, and a cancelled request says nothing", () => {
    expect(claimErrorMessage(new Error("User rejected the request."))).toBeNull();
    expect(claimErrorMessage({ shortMessage: 'reverted with custom error "AlreadyClaimed(uint256)"' })).toBe("You already have this badge.");
    expect(claimErrorMessage(new Error("NotEligible(1)"))).toMatch(/doesn't qualify/);
    expect(claimErrorMessage(new Error("RaceClosed(4)"))).toMatch(/closed/);
    expect(claimErrorMessage(new Error("UbiListClosed()"))).toMatch(/paused/);
    expect(claimErrorMessage(new Error("boom"))).toMatch(/didn't go through/);
    expect(claimKey({ type: "badge", badgeId: 2 })).toBe("badge-2");
    expect(claimKey({ type: "ubi", proof: [] })).toBe("ubi");
    expect(claimKey({ type: "race", raceId: 4, proof: [] })).toBe("race-4");
  });
});

describe("Badges: card markup", () => {
  const render = (props: Partial<Parameters<typeof BadgesCard>[0]> = {}) =>
    renderToStaticMarkup(createElement(BadgesCard, {
      tiles: badgeTiles(reads({ eligible: { ...none, 1: true } }), true),
      canClaim: true, pending: null, error: null, claimed: null, onClaim: () => {}, ...props,
    }));

  it("shows every badge under its group heading, and a Claim button only where one is claimable", () => {
    const html = render();
    for (const b of BADGES) expect(html).toContain(b.name);
    for (const g of BADGE_GROUPS) expect(html).toContain(`>${g.title}</h3>`);
    expect(html.indexOf(">Tiles</h3>")).toBeLessThan(html.indexOf("First Game"));
    expect(html.indexOf(">Streaks</h3>")).toBeLessThan(html.indexOf("3-Day Streak"));
    expect(html.indexOf(">Community</h3>")).toBeLessThan(html.indexOf("First UBI Contribution"));
    expect(html.match(/<button/g)?.length).toBe(1);
    expect(html).toContain('aria-label="Claim the First Game badge"');
    expect(html).toContain("can&#x27;t be transferred");
  });

  it("a claim in flight disables every button and says so", () => {
    const html = render({ tiles: badgeTiles(reads({ eligible: { ...none, 1: true, 2: true } }), true), pending: "badge-1" });
    expect(html).toContain("Claiming…");
    expect(html.match(/<button[^>]*disabled/g)?.length).toBe(2);
  });

  it("someone else's profile: no buttons and no claim note", () => {
    const html = render({ tiles: badgeTiles(reads({ held: { ...none, 1: true, 8: false } }), false), canClaim: false });
    expect(html).not.toContain("<button");
    expect(html).toContain("✓ Earned");
    expect(html).toContain("Not earned yet");
    expect(html).not.toContain("transferred");
  });

  it("an error is announced", () => {
    expect(render({ error: "You already have this badge." })).toMatch(/role="alert"[^>]*>You already have this badge\./);
  });
});

describe("Badges: list builders", () => {
  const row = (n: number, xp: number, username: string | null = `P${n}`): StandingRow =>
    ({ id: `0x${n.toString(16).padStart(40, "0")}`, username, firstSeen: 1000 + n, bountyXp: BigInt(xp) });

  it("team wallets: owners, the prize Safe, the funding wallet, the Safe signers and any extra, lowercase", () => {
    const t = teamWallets(["0xAAAA000000000000000000000000000000000001"], ["0xBBBB000000000000000000000000000000000002 "]);
    expect(t.has("0x53c12c3f238f41a57282579ac659a1741375c773")).toBe(true); // the Safe
    expect(t.has("0xcb6f72152db12546b21ef0dd5f614ca532531838")).toBe(true); // owner / funding wallet
    expect(t.has("0x6816e23a509a0c8ba9c5877ca5209574e7e5e112")).toBe(true); // owner
    expect(t.has("0xaaaa000000000000000000000000000000000001")).toBe(true);
    expect(t.has("0xbbbb000000000000000000000000000000000002")).toBe(true);
  });

  it("race: the first ten verified non-team wallets in rank order, with every skip and its reason", () => {
    const rows = Array.from({ length: 15 }, (_, i) => row(i + 1, 10_000 - i * 100));
    const verified = new Map(rows.map((r) => [r.id, true] as [string, boolean | null]));
    verified.set(rows[1].id, false);
    verified.set(rows[4].id, false);
    const team = new Set([rows[2].id]);
    const res = raceBadgeList(rows, verified, team, RACE_BADGE_SIZE);
    expect(res.complete).toBe(true);
    expect(res.listed.map((r) => r.rank)).toEqual([1, 4, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(res.skipped.map((s) => [s.rank, s.reason])).toEqual([[2, "not GoodDollar-verified"], [3, "team wallet"], [5, "not GoodDollar-verified"]]);
    expect(res.listed[0]).toMatchObject({ wallet: "0x0000000000000000000000000000000000000001", raceXp: "10000", username: "P1", verified: true });
  });

  it("race: an unread verification above the cut stops the list instead of skipping the wallet", () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(i + 1, 5_000 - i));
    const verified = new Map(rows.map((r) => [r.id, true] as [string, boolean | null]));
    verified.set(rows[3].id, null);
    const res = raceBadgeList(rows, verified, new Set(), 10);
    expect(res.complete).toBe(false);
    expect(res.unreadAt?.rank).toBe(4);
    // A team wallet needs no verification read.
    expect(raceBadgeList(rows, verified, new Set([rows[3].id]), 10).complete).toBe(true);
    // Fewer than ten eligible: the list is just shorter.
    expect(raceBadgeList(rows.slice(0, 3), verified, new Set(), 10).listed).toHaveLength(3);
  });

  it("race verification at the final block: kept only when both RPCs answer the same", () => {
    const keys = ["a", "b", "c", "d", "e"];
    const res = agreedReads(keys, [true, false, true, null, true], [true, false, false, true, null]);
    expect([...res.entries()]).toEqual([["a", true], ["b", false], ["c", null], ["d", null], ["e", null]]);
  });

  it("race: the list's first places are compared with the paid winners and a difference is reported", () => {
    // Season 5 (race 4): the paid winners needed 10+ Shop purchases; the badge rule doesn't, so
    // Champee_01 (#2 by race XP, verified, 4 purchases) sits between them on the badge list.
    const W = { p1: "0x00C8279d4B7289b386b60B516151aD54c0cb26C7", champ: "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4",
      bolo: "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247", xh: "0xF0CEe28C693E945129FdB2c32C90Ac567aA4F781" };
    const paid = [
      { place: 2, address: W.bolo.toLowerCase(), username: "Boloooo" },
      { place: 1, address: W.p1, username: "1234" },
      { place: 3, address: W.xh, username: "xthehacker" },
    ];
    const listed = [{ wallet: W.p1, username: "1234" }, { wallet: W.champ, username: "Champee_01" }, { wallet: W.bolo, username: "Boloooo" }, { wallet: W.xh, username: "xthehacker" }];
    const res = paidWinnersCheck(paid, listed);
    expect(res.winners).toBe(3);
    expect(res.match).toBe(false);
    expect(res.places.map((x) => [x.place, x.paidWinnerName, x.listedName, x.match])).toEqual([
      [1, "1234", "1234", true], [2, "Boloooo", "Champee_01", false], [3, "xthehacker", "Boloooo", false],
    ]);
    expect(res.places[1].paidWinner).toBe(W.bolo); // checksummed
    expect(paidWinnersCheck(paid, [listed[0], listed[2], listed[3]]).match).toBe(true);
    expect(paidWinnersCheck(paid, listed.slice(0, 1)).places[1]).toMatchObject({ listed: null, match: false });
    expect(paidWinnersCheck([], listed)).toEqual({ winners: 0, match: false, places: [] });
  });

  it("UBI: one row per buyer, merged across sources, ordered by first contribution, team wallets skipped", () => {
    const log = (buyer: string, block: number, tx: string, i: number, wei: bigint): UbiContributionLog =>
      ({ buyer, blockNumber: BigInt(block), transactionHash: tx, logIndex: i, amountPaid: wei * 20n, contribution: wei });
    const team = teamWallets([]);
    const logs = [
      log(B.toLowerCase(), 200, "0xb2", 1, 5n),
      log(A, 150, "0xa1", 0, 25n),
      log(B, 120, "0xb1", 3, 10n),
      log(B, 120, "0xB1", 3, 10n), // the same log again (another source, other case)
      log("0xcb6f72152DB12546b21ef0dD5F614Ca532531838", 100, "0xc1", 0, 25n),
    ];
    const res = ubiContributorList(logs, team);
    expect(res.logs).toBe(4);
    expect(res.listed).toEqual([
      { wallet: B, purchases: 2, contributed: "15", firstBlock: 120, firstTransaction: "0xb1" },
      { wallet: A, purchases: 1, contributed: "25", firstBlock: 150, firstTransaction: "0xa1" },
    ]);
    expect(res.skipped.map((s) => [s.wallet, s.reason])).toEqual([["0xcb6f72152DB12546b21ef0dD5F614Ca532531838", "team wallet"]]);
  });

  it("the contributor list starts at the UBI upgrade block", () => {
    expect(UBI_CONTRIBUTIONS_FROM_BLOCK).toBe(84_919_897n);
  });
});

describe("Badges: release state and the files wallets read", () => {
  const pub = join(__dirname, "../../public/badges");

  it("stays hidden until the deployed contract is set in a reviewed change", () => {
    expect(BADGES_ADDRESS).toBeNull();
    expect(BADGE_RACES.map((r) => r.raceId)).toEqual([4]);
    // No list is published before the Safe has a reviewed one to set.
    expect(existsSync(join(__dirname, "../../public", UBI_LIST_PATH))).toBe(false);
    const view = readFileSync(join(__dirname, "../../app/profile/[identifier]/ProfileView.tsx"), "utf8");
    expect(view).toContain("if (!badges.enabled) return null;");
  });

  it("Season 5 (race 4) publishes exactly the 10 wallets approved on 10 Dec, each with a working proof", () => {
    const approved = [
      "0x00C8279d4B7289b386b60B516151aD54c0cb26C7", "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4", "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247",
      "0xF0CEe28C693E945129FdB2c32C90Ac567aA4F781", "0xCd606a9b8f7425C47f5Bb76deD917BBbA03d778c", "0xAA5E2B37666aFca1B6aAC7b108A9BdECAA44DFe8",
      "0x613E0cc1F9B4A3E943949352EA2533172ee0B65c", "0xfF19D7DBe14C0f4f728F3100c565cd3366FDC575", "0x3255C0937EC3f543446E28b798549BF60A03E535",
      "0xBCf65f380a1F6948AD831A4f321c5Aeb6995970A",
    ];
    const file = parseRaceProofFile(JSON.parse(readFileSync(join(pub, "races/4.json"), "utf8")), 4)!;
    expect(file).not.toBeNull();
    expect(file.root).toBe("0xe32472e45b9f255a50a04f9470b0f013551940450d81fac12a8ba8f79c2b6191");
    expect(Object.keys(file.proofs).sort()).toEqual([...approved].sort());
    for (const w of approved) expect(proofReachesRoot(4, w as Hex, file.proofs[w], file.root)).toBe(true);
    // The reviewed list the root was built from is committed as the record, with the same wallets.
    const list = JSON.parse(readFileSync(join(__dirname, "../../../release/badges/race-4-list.json"), "utf8"));
    expect(list.verification.atBlock).toBe("83793641");
    expect([...list.wallets].sort()).toEqual([...approved].sort());
    // Every configured race has a well-formed published file whose title matches.
    for (const race of BADGE_RACES) {
      const f = parseRaceProofFile(JSON.parse(readFileSync(join(pub, `races/${race.raceId}.json`), "utf8")), race.raceId);
      expect(f?.title).toBe(race.title);
      expect(existsSync(join(pub, `metadata/${raceBadgeId(race.raceId)}.json`))).toBe(true);
    }
  });

  /** Width and height from a PNG's IHDR chunk; null if the file isn't a PNG. */
  const pngSize = (path: string) => {
    const b = readFileSync(path);
    if (b.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || b.subarray(12, 16).toString("ascii") !== "IHDR") return null;
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  };

  it("every metadata file uri() points to (1–8, collection) names a 512×512 PNG the app serves", () => {
    const names = new Map(BADGES.filter((b) => b.id !== null).map((b) => [b.id, b.name]));
    for (const f of ["1.json", "2.json", "3.json", "4.json", "5.json", "6.json", "7.json", "8.json", "collection.json"]) {
      const meta = JSON.parse(readFileSync(join(pub, "metadata", f), "utf8"));
      expect(meta.name).toBeTruthy();
      expect(meta.description).toBeTruthy();
      expect(meta.image).toMatch(/^https:\/\/blockslide\.app\/badges\/img\/[a-z0-9-]+\.png$/);
      expect(pngSize(join(pub, "img", meta.image.split("/").pop()))).toEqual({ width: 512, height: 512 });
      const id = Number(f.split(".")[0]);
      if (Number.isInteger(id)) expect(meta.name).toBe(names.get(id as 1));
    }
  });

  it("every tile's SVG exists, with a PNG beside it for the race metadata the list script writes", () => {
    for (const b of BADGES) {
      const svg = join(pub, "img", b.image.split("/").pop()!);
      expect(existsSync(svg)).toBe(true);
      expect(pngSize(svg.replace(/\.svg$/, ".png"))).toEqual({ width: 512, height: 512 });
    }
  });
});
