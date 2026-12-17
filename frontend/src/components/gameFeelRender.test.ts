import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ResultsV2 from "./ResultsV2";
import JourneyMap from "./JourneyMap";
import { EMPTY_PROGRESS } from "../lib/gameFeel";

const base = {
  score: 4820, highestTile: 512, maxCombo: 6, moveCount: 120, won: false, mood: "cheer" as const,
  newBest: true, prevBestScore: 4200, saved: false, onPlayAgain: () => {}, onJourney: () => {},
};

describe("ResultsV2", () => {
  it("shows the score, new-best bubble and the delta over the old best", () => {
    const html = renderToStaticMarkup(createElement(ResultsV2, base));
    expect(html).toContain("4,820");
    expect(html).toContain("New best!");
    expect(html).toContain("620 above your old best");
    expect(html).toContain("Not submitted yet");
    expect(html).toContain("See your journey");
    expect(html).toContain("/pip/pip-happy.svg");
  });

  it("says Saved on Celo only when the run was submitted, and hides the delta without a new best", () => {
    const html = renderToStaticMarkup(createElement(ResultsV2, { ...base, saved: true, newBest: false }));
    expect(html).toContain("Saved on Celo");
    expect(html).not.toContain("New best!");
    expect(html).not.toContain("above your old best");
  });
});

describe("JourneyMap", () => {
  it("lists the stops and the next stop for a new device", () => {
    const html = renderToStaticMarkup(createElement(JourneyMap, { progress: EMPTY_PROGRESS, onClose: () => {}, onPlay: () => {} }));
    expect(html).toContain("0 of 7 stops");
    expect(html).toContain("Next stop");
    expect(html).toContain("First game");
    expect(html).toContain("Play for this stop");
    expect(html).toContain("no games yet");
  });
});
