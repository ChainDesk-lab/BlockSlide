/**
 * Challenge UI (components/Challenges.tsx) rendered to static markup, the profile rows, and how the
 * app wires challenges into New Game and Submit (source checks, as for the other App flows).
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Address, Hex } from "viem";
import { CHALLENGE_TTL_MS, publicChallenge, type ChallengeRecord } from "../lib/challenges";

vi.mock("../hooks/useChallenges", () => ({
  useCreateChallenge: () => ({ state: { status: "idle" }, create: () => {}, reset: () => {} }),
  useProfileChallenges: () => ({ data: undefined, isLoading: false, isError: false }),
}));
const { ChallengeBanner, ChallengeCard, canPlay, challengeHeadline, nameOf, profileRow } = await import("./Challenges");

const ALICE = "0x00000000000000000000000000000000000000a1" as Address;
const BOB = "0x00000000000000000000000000000000000000b2" as Address;
const CAROL = "0x00000000000000000000000000000000000000c3" as Address;
const SEED = ("0x" + "5c".repeat(32)) as Hex;
const NAMES = { [ALICE]: "olivia", [BOB]: "sam" };
const now = Date.now();
const rec = (over: Partial<ChallengeRecord> = {}) => publicChallenge({
  v: 1, id: "k3J9xQ2mPq7w", challenger: ALICE, seed: SEED, score: 12_340, highestTile: 1024, moveCount: 700,
  gameTx: ("0x" + "11".repeat(32)) as Hex, gameBlock: 1, gameAt: now - 60_000,
  createdAt: now - 3_600_000, expiresAt: now - 3_600_000 + CHALLENGE_TTL_MS, opponent: null, acceptedAt: null, result: null, ...over,
});
const finished = (score: number) => rec({ opponent: BOB, acceptedAt: now - 1_000, result: { score, highestTile: 2048, moveCount: 800, tx: ("0x" + "22".repeat(32)) as Hex, block: 2, at: now - 500 } });

describe("headlines", () => {
  it("speak to whoever is looking", () => {
    expect(challengeHeadline(rec(), NAMES, CAROL)).toBe("olivia challenges you: beat 12,340");
    expect(challengeHeadline(rec(), NAMES, ALICE)).toBe("Waiting for a friend to play");
    expect(challengeHeadline(rec({ opponent: BOB }), NAMES, ALICE)).toBe("sam is playing your challenge");
    expect(challengeHeadline(rec({ opponent: BOB }), NAMES, BOB)).toBe("Beat olivia's 12,340");
    expect(challengeHeadline(rec({ opponent: BOB }), NAMES, CAROL)).toBe("sam is playing this challenge");
    expect(challengeHeadline(finished(13_200), NAMES, BOB)).toBe("You won by 860");
    expect(challengeHeadline(finished(13_200), NAMES, ALICE)).toBe("You lost by 860");
    expect(challengeHeadline(finished(13_200), NAMES, CAROL)).toBe("sam won");
    expect(challengeHeadline(finished(12_340), NAMES, CAROL)).toBe("olivia and sam tied");
    expect(challengeHeadline(rec({ expiresAt: now - 1 }), NAMES, CAROL)).toBe("This challenge has expired");
  });
});

describe("names", () => {
  it("fall back to the leaderboard's Player-XXXX name", () => {
    expect(nameOf(CAROL, NAMES)).toBe("Player-00C3");
    expect(nameOf(ALICE.toUpperCase().replace("0X", "0x"), NAMES)).toBe("olivia");
    const leaderboard = readFileSync(join(__dirname, "Leaderboard.tsx"), "utf8");
    expect(leaderboard).toContain("return `Player-${addr.slice(-4).toUpperCase()}`;");
  });
});

describe("who can play", () => {
  it("anyone but the challenger while open; only the opponent once taken; nobody when finished or expired", () => {
    expect(canPlay(rec(), CAROL)).toBe(true);
    expect(canPlay(rec(), null)).toBe(true);
    expect(canPlay(rec(), ALICE)).toBe(false);
    expect(canPlay(rec({ opponent: BOB }), BOB)).toBe(true);
    expect(canPlay(rec({ opponent: BOB }), CAROL)).toBe(false);
    expect(canPlay(finished(1), BOB)).toBe(false);
    expect(canPlay(rec({ expiresAt: now - 1 }), CAROL)).toBe(false);
  });
});

describe("profile rows", () => {
  it("read from the profile owner's side", () => {
    const c = finished(13_200);
    expect(profileRow(c, ALICE, NAMES)).toMatchObject({ versus: "sam", outcome: "lost", label: "Lost", scores: "12,340 vs 13,200", role: "Sent" });
    expect(profileRow(c, BOB, NAMES)).toMatchObject({ versus: "olivia", outcome: "won", label: "Won", scores: "13,200 vs 12,340", role: "Received" });
    expect(profileRow(rec(), ALICE, NAMES)).toMatchObject({ versus: "Open challenge", versusAddress: null, label: "Waiting", scores: "12,340 vs –" });
    expect(profileRow(rec({ expiresAt: now - 1 }), ALICE, NAMES).label).toBe("Expired");
  });
});

describe("rendered", () => {
  it("the challenge card shows both scores, the time left, the action and both transactions", () => {
    const html = renderToStaticMarkup(createElement(ChallengeCard, { c: finished(13_200), names: NAMES, me: BOB, linkChanged: false, action: createElement("span", null, "ACTION") }));
    expect(html).toContain("You won by 860");
    expect(html).toContain("12,340");
    expect(html).toContain("13,200");
    expect(html).toContain("ACTION");
    expect(html).toContain(`https://celoscan.io/tx/0x${"11".repeat(32)}`);
    expect(html).toContain(`https://celoscan.io/tx/0x${"22".repeat(32)}`);
    expect(html).not.toContain("This link was edited");
    const open = renderToStaticMarkup(createElement(ChallengeCard, { c: rec(), names: NAMES, me: CAROL, linkChanged: true, action: null }));
    expect(open).toMatch(/4[67] h left/);
    expect(open).toContain("This link was edited");
  });

  it("the banner offers Play to a friend, can't be closed mid-game, and asks a visitor to sign in", () => {
    const base = { c: rec(), names: NAMES, acceptState: "idle" as const, acceptMessage: null, starting: false, onPlay: () => {} };
    const friend = renderToStaticMarkup(createElement(ChallengeBanner, { ...base, me: CAROL, onChallengeBoard: false, onClose: () => {} }));
    expect(friend).toContain("Play this challenge");
    expect(friend).toContain('aria-label="Close challenge"');
    const playing = renderToStaticMarkup(createElement(ChallengeBanner, { ...base, c: rec({ opponent: CAROL }), me: CAROL, onChallengeBoard: true }));
    expect(playing).toContain("Challenge on: beat 12,340");
    expect(playing).not.toContain("Play this challenge");
    expect(playing).not.toContain("Close challenge");
    const visitor = renderToStaticMarkup(createElement(ChallengeBanner, { ...base, me: null, onChallengeBoard: false }));
    expect(visitor).toContain("Sign in to play");
    expect(visitor).not.toContain("Play this challenge");
    const taken = renderToStaticMarkup(createElement(ChallengeBanner, { ...base, c: rec({ opponent: BOB }), me: CAROL, onChallengeBoard: true, acceptState: "taken", acceptMessage: null }));
    expect(taken).toContain("Your game still counts as a normal game");
  });
});

describe("wired into the app", () => {
  const app = readFileSync(join(__dirname, "../App.tsx"), "utf8");
  const session = readFileSync(join(__dirname, "../hooks/useGameSession.ts"), "utf8");

  it("New Game never passes its click event on as a challenge seed", () => {
    expect(app).toContain("onNewGame: newOrdinaryGame,");
    expect(app).toMatch(/const newOrdinaryGame = \(\) => \{[\s\S]*?void handleNewGame\(\);/);
    expect(app).toContain("}, challengeSeed ? { seed: challengeSeed } : undefined);");
  });

  it("a challenge game goes through the same verification gate as any game", () => {
    const handler = app.slice(app.indexOf("const handleNewGame = async"), app.indexOf("startSession(async (newSeed)"));
    expect(handler).toContain("await refreshGamesStarted()");
    expect(app).toContain("handleNewGame(next.seed);");
  });

  it("the share card appears only after a confirmed submit", () => {
    expect(app).toContain('{CHALLENGES_ENABLED && phase === "done" && lastSubmit && <ChallengeShareCard gameTx={lastSubmit.txHash} score={lastSubmit.score} />}');
  });

  it("startSession commits the challenge seed, and refuses to replace a live game on another seed", () => {
    expect(session).toContain("const seed = fixedSeed ?? generateSeed();");
    const from = session.indexOf("if (fixedSeed && freshSession)");
    const preflight = session.slice(from, session.indexOf("} else if (", from));
    expect(preflight).toMatch(/decision === "busy"\) \{\s*setError\(CHALLENGE_BUSY_MESSAGE\);\s*return;/);
    // A challenge is never played off-chain (no wallet, or the wrong network).
    expect(session).toMatch(/if \(fixedSeed && \(!address \|\| !contractDeployed\)\) \{\s*setError\([^)]*\);\s*return;/);
    expect(session).toMatch(/if \(fixedSeed && isWrongChain\) \{\s*setError\([^)]*\);\s*return;/);
  });
});
