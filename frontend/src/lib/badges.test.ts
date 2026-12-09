/**
 * Profile Badges section (docs/design/ACHIEVEMENT_BADGES.md): each tile's state, the race-proof checks that
 * decide whether a claim is offered, and the card's markup.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { concat, keccak256, zeroHash, type Hex } from "viem";
import { BADGES, badgeTiles, claimErrorMessage, claimKey, type BadgeReads } from "./badges";
import { claimableProof, parseRaceProofFile, proofReachesRoot, raceBadgeId, raceLeaf } from "./badgeProof";
import { BadgesCard } from "../components/BadgesCard";
import { BADGES_ADDRESS } from "./constants";
import { BADGE_RACES } from "../config/badges";

const A = "0x00C8279d4B7289b386b60B516151aD54c0cb26C7";
const B = "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247";
const C = "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4";
const pair = (x: Hex, y: Hex) => (BigInt(x) < BigInt(y) ? keccak256(concat([x, y])) : keccak256(concat([y, x])));

const reads = (over: Partial<BadgeReads> = {}): BadgeReads => ({
  held: { 1: false, 2: false, 3: false },
  eligible: { 1: false, 2: false, 3: false },
  bestTile: 1024,
  streak: 3,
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
    expect(proofReachesRoot(4, A, [leafB], root)).toBe(true);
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
    // A file whose proofs don't reach its own root offers nothing.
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

describe("Badges: tile states", () => {
  it("loading and unreadable states never show a claim or a progress number", () => {
    expect(badgeTiles("loading", true).every((t) => t.state.kind === "loading")).toBe(true);
    expect(badgeTiles("error", true).every((t) => t.state.kind === "unavailable")).toBe(true);
  });

  it("own profile: eligible is claimable, held is earned, the rest shows progress", () => {
    const tiles = badgeTiles(reads({ eligible: { 1: true, 2: false, 3: false }, bestTile: 2048, streak: 3 }), true);
    expect(stateOf(tiles, "first2048")).toEqual({ kind: "claimable", target: { type: "badge", badgeId: 1 } });
    expect(stateOf(tiles, "streak7")).toEqual({ kind: "locked", progress: "Current streak 3 of 7 days" });
    expect(stateOf(tiles, "streak30")).toEqual({ kind: "locked", progress: "Current streak 3 of 30 days" });
    expect(stateOf(tiles, "race")).toEqual({ kind: "locked", progress: "Finish in the top 10 of a Leaderboard Race" });

    const after = badgeTiles(reads({ held: { 1: true, 2: false, 3: false }, eligible: { 1: true, 2: false, 3: false } }), true);
    expect(stateOf(after, "first2048")).toEqual({ kind: "earned" });
    expect(stateOf(badgeTiles(reads({ bestTile: 1024 }), true), "first2048")).toEqual({ kind: "locked", progress: "Best tile 1,024 of 2,048" });
    expect(stateOf(badgeTiles(reads({ bestTile: 0 }), true), "first2048")).toEqual({ kind: "locked", progress: "Reach the 2048 tile" });
  });

  it("someone else's profile: earned or not earned yet, never a claim or their progress", () => {
    const tiles = badgeTiles(reads({ held: { 1: false, 2: true, 3: false }, eligible: { 1: true, 2: true, 3: false } }), false);
    expect(stateOf(tiles, "first2048")).toEqual({ kind: "locked", progress: "Not earned yet" });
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
    // Holding one race badge doesn't hide the claim for another.
    expect(stateOf(badgeTiles(reads({ races: [r(4, "Season 5", true, null), r(6, "Season 6", false, proof)] }), true), "race").kind).toBe("claimable");
    // Not the player's own profile: a proof is never offered.
    expect(stateOf(badgeTiles(reads({ races: [r(4, "Season 5", false, proof)] }), false), "race")).toEqual({ kind: "locked", progress: "Not earned yet" });
  });

  it("claim errors are worded, and a cancelled request says nothing", () => {
    expect(claimErrorMessage(new Error("User rejected the request."))).toBeNull();
    expect(claimErrorMessage({ shortMessage: 'reverted with custom error "AlreadyClaimed(uint256)"' })).toBe("You already have this badge.");
    expect(claimErrorMessage(new Error("NotEligible(1)"))).toMatch(/doesn't qualify/);
    expect(claimErrorMessage(new Error("RaceClosed(4)"))).toMatch(/closed/);
    expect(claimErrorMessage(new Error("boom"))).toMatch(/didn't go through/);
    expect(claimKey({ type: "badge", badgeId: 2 })).toBe("badge-2");
    expect(claimKey({ type: "race", raceId: 4, proof: [] })).toBe("race-4");
  });
});

describe("Badges: card markup", () => {
  const render = (props: Partial<Parameters<typeof BadgesCard>[0]> = {}) =>
    renderToStaticMarkup(createElement(BadgesCard, {
      tiles: badgeTiles(reads({ eligible: { 1: true, 2: false, 3: false } }), true),
      canClaim: true, pending: null, error: null, claimed: null, onClaim: () => {}, ...props,
    }));

  it("shows all four badges and a Claim button only where one is claimable", () => {
    const html = render();
    for (const b of BADGES) expect(html).toContain(b.name);
    expect(html.match(/<button/g)?.length).toBe(1);
    expect(html).toContain('aria-label="Claim the First 2048 badge"');
    expect(html).toContain("can&#x27;t be transferred");
  });

  it("a claim in flight disables every button and says so", () => {
    const html = render({ pending: "badge-1" });
    expect(html).toContain("Claiming…");
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  it("someone else's profile: no buttons and no claim note", () => {
    const html = render({ tiles: badgeTiles(reads({ held: { 1: true, 2: false, 3: false } }), false), canClaim: false });
    expect(html).not.toContain("<button");
    expect(html).toContain("✓ Earned");
    expect(html).toContain("Not earned yet");
    expect(html).not.toContain("transferred");
  });

  it("an error is announced", () => {
    expect(render({ error: "You already have this badge." })).toMatch(/role="alert"[^>]*>You already have this badge\./);
  });
});

describe("Badges: release state", () => {
  it("stays hidden until the deployed contract is set in a reviewed change", () => {
    expect(BADGES_ADDRESS).toBeNull();
    expect(BADGE_RACES).toEqual([]);
    const view = readFileSync(join(__dirname, "../../app/profile/[identifier]/ProfileView.tsx"), "utf8");
    expect(view).toContain("if (!badges.enabled) return null;");
  });

  it("every metadata file the contract's uri() points to exists, with an image the app serves", () => {
    const pub = join(__dirname, "../../public/badges");
    for (const f of ["1.json", "2.json", "3.json", "collection.json"]) {
      const meta = JSON.parse(readFileSync(join(pub, "metadata", f), "utf8"));
      expect(meta.image).toMatch(/^https:\/\/blockslide\.app\/badges\/img\/[a-z0-9-]+\.svg$/);
      expect(existsSync(join(pub, "img", meta.image.split("/").pop()))).toBe(true);
    }
    for (const b of BADGES) expect(existsSync(join(pub, "img", b.image.split("/").pop()!))).toBe(true);
  });
});
