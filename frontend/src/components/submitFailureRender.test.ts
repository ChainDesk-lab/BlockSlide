import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import GameOverSheet, { type GameOverSheetProps } from "./GameOverSheet";
import { TIER_LINES, progressCopy } from "../lib/celebration";

// Mirrors gameFeelRender.test.ts's base props: the error stage of the game-over sheet, with the new issue/code fields.
const base: GameOverSheetProps = {
  onClose: () => {}, stage: "error", score: 4820, highestTile: 512, newBest: false, isEmail: false, hint: null, error: null,
  claim: { status: "idle", error: null, verify: false, claimed: null }, claimLabel: "Claim 25 G$", onClaimNow: () => {}, onVerifyClaim: () => {},
  claimed: undefined, daily: null, verified: true, streak: null, celebration: null, onSubmit: () => {}, onPlayAgain: () => {}, onJourney: () => {},
} as unknown as GameOverSheetProps;
const render = (p: Partial<GameOverSheetProps>) => renderToStaticMarkup(createElement(GameOverSheet, { ...base, ...p }));
// The claim line lives in the celebration (done) stage, as in gameFeelRender.test.ts.
const claimHtml = (claim: Partial<GameOverSheetProps["claim"]>) =>
  render({ stage: "done", celebration: CELEBRATION, claim: { status: "idle", error: null, verify: false, claimed: null, ...claim } });
const CELEBRATION = {
  line: TIER_LINES.best[0],
  progress: progressCopy({
    verified: true, score: 900, minScore: 500, rewardG: 25, rewardsPerPlayer: 4, rewardsLeft: 4,
    gamesToday: 7, gamesPerReward: 7, earnedG: 25, known: true,
  }, 1, []),
  tierBest: true,
};

describe("submit failure on the game-over sheet", () => {
  it("a failed save shows the friendly line, a support code, and Retry", () => {
    const html = render({ issue: { title: null, code: "SND-NOACTIVESESSION", pending: false } });
    expect(html).toContain("Something went wrong saving your game. Your run is still here.");
    expect(html).toContain("Error code SND-NOACTIVESESSION");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Check again");
  });

  it("an unconfirmed save says so, offers Check again, and never says it failed", () => {
    const html = render({ issue: { title: "Still confirming on Celo. Check again", code: "RCP-PENDING", pending: true } });
    expect(html).toContain("Still confirming on Celo. Check again");
    expect(html).toContain("Check again");
    expect(html).toContain("Error code RCP-PENDING");
    expect(html).not.toContain("Something went wrong saving your game");
    expect(html).not.toContain(">Retry<");
  });

  it("the friendly line is still shown when no issue is set (gate errors)", () => {
    const html = render({ issue: null });
    expect(html).toContain("Something went wrong saving your game. Your run is still here.");
    expect(html).not.toContain("Error code");
  });

  it("a claim that was recovered shows as claimed, not as an error", () => {
    const html = claimHtml({ status: "claimed" });
    expect(html).toContain("Reward claimed");
  });

  it("a failed claim shows its code under the message", () => {
    const html = claimHtml({ status: "error", error: "Something went wrong claiming your reward. Nothing was lost. Try again.", code: "CLM-REVERTED" });
    expect(html).toContain("Error code CLM-REVERTED");
  });
});
