import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ResultsV2, { type ResultsV2Props } from "./ResultsV2";
import type { SubmitReward } from "../hooks/useDailyRewards";
import JourneyMap from "./JourneyMap";
import ChristmasPip from "./ChristmasPip";
import { EMPTY_PROGRESS } from "../lib/gameFeel";
import { toDailyView, type DailyView } from "../lib/dailyReward";

const daily: DailyView = toDailyView({
  day: 20804n, enabled: true, gamesToday: 4n, gamesPerReward: 7n, rewardsPaidToday: 1n, rewardsPerPlayer: 4n,
  rewardAmount: 25n * 10n ** 18n, minScore: 500n, budgetLeftToday: 2500n * 10n ** 18n, poolBalance: 20000n * 10n ** 18n,
});

const base: ResultsV2Props = {
  score: 4820, highestTile: 512, maxCombo: 6, won: false, mood: "cheer",
  newBest: true, prevBestScore: 4200, saved: false, daily, streak: { days: 3, active: true, keepUntil: null },
  verified: true, reward: { status: "idle" } as SubmitReward, onPlayAgain: () => {}, onJourney: () => {},
};
const render = (p: Partial<typeof base> = {}) => renderToStaticMarkup(createElement(ResultsV2, { ...base, ...p }));

describe("ResultsV2", () => {
  it("shows the score, new-best bubble and the delta over the old best", () => {
    const html = render();
    expect(html).toContain("4,820");
    expect(html).toContain("New best!");
    expect(html).toContain("620 above your old best");
    expect(html).toContain("Not submitted yet");
    expect(html).toContain("See your journey");
  });

  it("says Saved on Celo only when submitted, and hides the delta without a new best", () => {
    const html = render({ saved: true, newBest: false });
    expect(html).toContain("Saved on Celo");
    expect(html).not.toContain("New best!");
    expect(html).not.toContain("above your old best");
  });

  it("shows the daily line from the chain and the rewards left", () => {
    const html = render();
    expect(html).toContain("4/7 games today · 3 rewards left · 25 G$ each");
  });

  it("shows the paid reward, with the Pip celebration image in the parent", () => {
    const html = render({ reward: { status: "paid", rewardG: 25 } });
    expect(html).toContain("+25 G$");
    expect(html).toContain("Daily reward paid");
  });

  it("explains a game under 500 and an unverified player", () => {
    expect(render({ score: 300, newBest: false })).toContain("Score 500+ to count toward today&#x27;s reward");
    expect(render({ verified: false })).toContain("Verify your identity to count toward today&#x27;s reward");
  });

  it("shows the streak and a paused note when it has lapsed", () => {
    expect(render()).toContain("3 days");
    expect(render({ streak: { days: 5, active: false, keepUntil: null } })).toContain("paused: play to restart");
    expect(render({ streak: null } as never)).toContain("…");
  });
});

describe("JourneyMap", () => {
  it("draws seven track stops with the reward at the end", () => {
    const html = renderToStaticMarkup(createElement(JourneyMap, { daily, progress: EMPTY_PROGRESS, onClose: () => {}, onPlay: () => {} }));
    expect(html).toContain("4 of 7 games");
    expect(html).toContain("Game 1");
    expect(html).toContain("25 G$");
    expect(html).toContain("Up to 4 rewards a day");
    expect(html).toContain("Game 5 of 7");
    expect(html).toContain("Your bests on this device");
  });

  it("shows a loading state before the chain read arrives", () => {
    const html = renderToStaticMarkup(createElement(JourneyMap, { daily: null, progress: EMPTY_PROGRESS, onClose: () => {}, onPlay: () => {} }));
    expect(html).toContain("Reading your daily progress");
  });
});

describe("ChristmasPip", () => {
  it("renders the Christmas artwork only when shown", () => {
    expect(renderToStaticMarkup(createElement(ChristmasPip, { show: false, day: "2026-12-25" }))).toBe("");
    const html = renderToStaticMarkup(createElement(ChristmasPip, { show: true, day: "2026-12-25" }));
    expect(html).toContain("/pip/pip-christmas.svg");
    expect(html).toContain("Later");
  });
});
