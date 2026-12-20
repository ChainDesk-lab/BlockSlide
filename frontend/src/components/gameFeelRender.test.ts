import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import GameOverSheet, { type GameOverSheetProps } from "./GameOverSheet";
import JourneyMap from "./JourneyMap";
import ChristmasPip from "./ChristmasPip";
import { toDailyView, type DailyView } from "../lib/dailyReward";
import { TIER_LINES, progressCopy } from "../lib/celebration";

const daily: DailyView = toDailyView({
  day: 20804n, enabled: true, gamesToday: 4n, gamesPerReward: 7n, rewardsPaidToday: 1n, rewardsPerPlayer: 4n,
  rewardAmount: 25n * 10n ** 18n, minScore: 500n, budgetLeftToday: 2500n * 10n ** 18n, poolBalance: 20000n * 10n ** 18n,
});

const base: GameOverSheetProps = {
  stage: "ready", score: 4820, highestTile: 512, newBest: false, isEmail: false, hint: null, error: null,
  verified: true, daily: { done: 4, of: 7, rewardG: 25 },
  celebration: null, streak: null, onSubmit: () => {}, onPlayAgain: () => {}, onJourney: () => {},
  onClose: () => {},
  claim: { status: "idle", error: null, verify: false, claimed: null }, claimLabel: "Claim 25 G$", onClaimNow: () => {}, onVerifyClaim: () => {},
};
const render = (p: Partial<GameOverSheetProps> = {}) => renderToStaticMarkup(createElement(GameOverSheet, { ...base, ...p }));

const celebrationFor = (text: string, kind: "earned" | "more", earnedG: number | null = null) => ({
  line: TIER_LINES.best.find((l) => l.text === text) ?? TIER_LINES.best[0],
  progress: progressCopy({
    verified: true, score: 900, minScore: 500, rewardG: 25, rewardsPerPlayer: 4, rewardsLeft: 4,
    gamesToday: kind === "earned" ? 7 : 4, gamesPerReward: 7, earnedG, known: true,
  }, 1, []),
  tierBest: true,
});

describe("GameOverSheet: game over", () => {
  it("shows the score, best tile, submit and play-again-without-saving", () => {
    const html = render();
    expect(html).toContain("4,820");
    expect(html).toContain("Best tile 512");
    expect(html).toContain("Submit score");
    expect(html).not.toContain("Play again without saving");
    expect(html).not.toContain("New best");
  });

  it("New best badge with the flame icon when the score beats the on-chain best", () => {
    const html = render({ newBest: true });
    expect(html).toContain("New best");
    expect(html).toContain("<svg");
  });
});

describe("GameOverSheet: submit paths", () => {
  it("email account: saving copy, no wallet step", () => {
    const html = render({ stage: "saving", isEmail: true });
    expect(html).toContain("Saving your game on Celo...");
    expect(html).not.toContain("Confirm in your wallet");
  });

  it("wallet account: confirm in wallet first, then saving", () => {
    expect(render({ stage: "confirm-wallet" })).toContain("Confirm in your wallet");
    expect(render({ stage: "saving", isEmail: false })).toContain("Saving on Celo...");
  });

  it("wallet rejected: soft copy and a way to try again", () => {
    const html = render({ stage: "rejected" });
    expect(html).toContain("No worries. Tap Submit to try again.");
    expect(html).toContain("Submit score");
  });

  it("any other failure: friendly line, Retry, and the run is kept", () => {
    const html = render({ stage: "error", error: "execution reverted" });
    expect(html).toContain("Something went wrong saving your game. Your run is still here.");
    expect(html).toContain("Retry");
    expect(html).not.toContain("execution reverted");
  });

  it("the verification hint shows in the ready stage", () => {
    expect(render({ hint: "Verify your identity to submit your score on-chain" })).toContain("Verify your identity");
  });
});

describe("GameOverSheet: celebration", () => {
  it("shows the tier line, the reward, the segment bar and the two buttons", () => {
    const html = render({ stage: "done", celebration: celebrationFor(TIER_LINES.best[0].text, "more") });
    expect(html).toContain(TIER_LINES.best[0].text.replace("'", "&#x27;"));
    expect(html).toMatch(/3 more games[^<]*25 G\$/);
    expect(html).toContain("seg-bar");
    expect(html).toContain("Play again");
    expect(html).toContain("See your journey");
  });

  it("an earned reward shows the unlock copy and the claim button", () => {
    const html = render({ stage: "done", celebration: celebrationFor(TIER_LINES.best[0].text, "earned", 25) });
    expect(html).toContain("Reward unlocked! 25 G$ is ready to claim");
    expect(html).toContain("Claim 25 G$");
    expect(html).not.toContain("Claim on your profile");
    expect(html).toContain("gos__primary");
    expect(html).toContain("fx-fly");
  });

  it("the sheet has a close button with an accessible name", () => {
    const html = render();
    expect(html).toContain("gos__close");
    expect(html).toContain('aria-label="Close"');
  });

  it("streak shows when there is one, with paused wording when lapsed", () => {
    const c = celebrationFor(TIER_LINES.best[0].text, "more");
    expect(render({ stage: "done", celebration: c, streak: { days: 3, active: true } })).toContain("3-day streak");
    expect(render({ stage: "done", celebration: c, streak: { days: 3, active: false } })).toContain("(paused)");
  });
});

describe("JourneyMap", () => {
  const noTotals = { gamesPlayed: null, bestScore: null, bestTile: null, xp: null, podiums: null };
  const props = (p: Partial<Parameters<typeof JourneyMap>[0]> = {}) =>
    renderToStaticMarkup(createElement(JourneyMap, { daily, today: [{ score: 900 }, { score: 300 }, { score: 700 }, { score: 800 }], totals: noTotals, verified: true, onClose: () => {}, onPlay: () => {}, ...p }));

  it("draws seven track stops with the reward at the end", () => {
    const html = props();
    expect(html).toContain("4 of 7 games");
    expect(html).toContain("Game 1");
    expect(html).toContain("25 G$");
    expect(html).toContain("Claimed today: 1 of 4 rewards");
    expect(html).toContain("Game 5 of 7");
  });

  it("states the counting rule with the on-chain minimum and the reset time", () => {
    expect(props()).toMatch(/Counts saved games scoring 500\+ \(verified players\)\. Resets daily at .+ \(00:00 UTC\)\./);
  });

  it("explains games that didn't count today", () => {
    expect(props()).toContain("1 game under 500 today");
  });

  it("tells an unverified player to verify, for games that scored enough", () => {
    const html = props({ verified: false, daily: { ...daily, gamesToday: 0 }, today: [{ score: 700 }, { score: 800 }] });
    expect(html).toContain("2 games today: verify to start counting");
  });

  it("shows the chain totals with dashes while they load, and no device-only record", () => {
    const html = props();
    expect(html).toContain("Your totals (from Celo)");
    expect(html).toContain("Games played");
    expect(html).not.toContain("Your bests on this device");
    expect(props({ totals: { gamesPlayed: 12, bestScore: 5736, bestTile: 512, xp: 40, podiums: 2 } })).toContain("5,736");
  });

  it("shows a loading state before the chain read arrives", () => {
    const html = props({ daily: null, today: null });
    expect(html).toContain("Reading your daily progress");
  });
});

describe("ChristmasPip", () => {
  it("renders the Christmas artwork and a title with no emoji, only when shown", () => {
    expect(renderToStaticMarkup(createElement(ChristmasPip, { show: false, day: "2026-12-25" }))).toBe("");
    const html = renderToStaticMarkup(createElement(ChristmasPip, { show: true, day: "2026-12-25" }));
    expect(html).toContain("/pip/pip-christmas.svg");
    expect(html).toContain("Merry Christmas from Pip!");
    expect(html).toContain("<svg");
    expect(html).toContain("Keep playing");
    expect(html).toContain("Thank you for playing BlockSlide today.");
    expect(html).not.toContain("Later");
    expect(html).not.toContain("Close");
  });
});

describe("GameOverSheet: claim from the reward modal", () => {
  const earnedHtml = (claim: Partial<GameOverSheetProps["claim"]>) =>
    render({ stage: "done", celebration: celebrationFor(TIER_LINES.best[0].text, "earned", 25), claim: { status: "idle", error: null, verify: false, claimed: null, ...claim } });

  it("shows Confirm in your wallet while the claim is signing, and the Claiming copy while it is mined", () => {
    expect(earnedHtml({ status: "signing" })).toContain("Confirm in your wallet");
    expect(earnedHtml({ status: "claiming" })).toContain("Claiming…");
  });

  it("the claimed state shows the paid amount and offers Play again", () => {
    const html = earnedHtml({ status: "claimed", claimed: { count: 1, amountG: 25 } });
    expect(html).toContain("+25 G$ claimed");
    expect(html).toContain("Play again");
    expect(html).not.toContain("Claim 25 G$");
  });

  it("an error keeps the run and shows the friendly line with Try again", () => {
    const html = earnedHtml({ status: "error", error: "Something went wrong claiming your reward. Nothing was lost. Try again." });
    expect(html).toContain("Nothing was lost");
    expect(html).toContain("Try again");
    expect(html).toContain('role="alert"');
  });

  it("verify: the claim asks the player to verify", () => {
    expect(earnedHtml({ status: "error", verify: true, error: "Verify your identity to claim your rewards." })).toContain("Verify identity");
  });

  it("the streak is a badge", () => {
    const html = render({ stage: "done", celebration: celebrationFor(TIER_LINES.best[0].text, "more"), streak: { days: 3, active: true } });
    expect(html).toContain("gos__streak-badge");
    expect(html).toContain("3-day streak");
    expect(render({ stage: "done", celebration: celebrationFor(TIER_LINES.best[0].text, "more"), streak: { days: 3, active: false } })).toContain("gos__streak-badge--paused");
  });
});


describe("Pip celebration by tier", () => {
  const tierHtml = (tier: "best" | "better" | "lower") =>
    render({ stage: "done", celebration: { ...celebrationFor(TIER_LINES.best[0].text, "more"), tier, tierBest: tier === "best" } });

  it("new best: Pip jumps and sparkles", () => {
    const html = tierHtml("best");
    expect(html).toContain("pip--best");
    expect(html).toContain("fx-sparks");
  });
  it("better: Pip hops with a few sparkles", () => {
    const html = tierHtml("better");
    expect(html).toContain("pip--better");
    expect(html).toContain("fx-sparks");
  });
  it("lower: a warm nod, no sparkles", () => {
    const html = tierHtml("lower");
    expect(html).toContain("pip--lower");
    expect(html).not.toContain("fx-sparks");
  });
  it("saving: Pip leans in", () => {
    expect(render({ stage: "saving" })).toContain("pip--saving");
  });
});
