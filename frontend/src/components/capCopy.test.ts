import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import GameOverSheet, { type GameOverSheetProps } from "./GameOverSheet";
import { DailyChipView } from "./DailyChip";
import { capReached, capReadyLine, capTitle } from "../lib/dailyReward";

const base = {
  onClose: () => {}, stage: "ready", score: 4820, highestTile: 512, newBest: false, isEmail: false, hint: null, error: null,
  claim: { status: "idle", error: null, verify: false, claimed: null }, claimLabel: "Claim 25 G$", onClaimNow: () => {}, onVerifyClaim: () => {},
  claimed: undefined, streak: null, celebration: null, onSubmit: () => {}, onPlayAgain: () => {}, onJourney: () => {}, verified: true,
} as unknown as GameOverSheetProps;
const sheet = (daily: GameOverSheetProps["daily"]) => renderToStaticMarkup(createElement(GameOverSheet, { ...base, daily }));

describe("the daily cap is the copy when it is used up", () => {
  it("the wording is exact", () => {
    expect(capTitle(4)).toBe("All 4 rewards earned today");
    expect(capReadyLine(4)).toBe("All 4 rewards earned today. Submit to keep your streak and climb the leaderboard");
  });

  it("capReached is true only when no rewards are left today", () => {
    expect(capReached({ rewardsLeft: 0 })).toBe(true);
    expect(capReached({ rewardsLeft: 1 })).toBe(false);
  });

  it("ready state at the cap: the cap line, and no progress bar toward the G$ reward", () => {
    const html = sheet({ done: 3, of: 7, rewardG: 25, rewardsLeft: 0, rewardsPerPlayer: 4 });
    expect(html).toContain("All 4 rewards earned today. Submit to keep your streak and climb the leaderboard");
    expect(html).not.toContain("to count toward your 25 G$");
    expect(html).not.toContain("3/7 today");
    expect(html).not.toContain("gos__daily-bar");
  });

  it("ready state with rewards left: the progress bar stays", () => {
    const html = sheet({ done: 3, of: 7, rewardG: 25, rewardsLeft: 2, rewardsPerPlayer: 4 });
    expect(html).toContain("3/7 today. Submit to count toward your 25 G$");
    expect(html).not.toContain("All 4 rewards earned today");
  });

  it("the play-screen chip at the cap shows the cap, not Done for today", () => {
    const html = renderToStaticMarkup(createElement(DailyChipView, {
      state: { kind: "done", of: 4 }, address: "0x1111111111111111111111111111111111111111", onOpenJourney: () => {},
    }));
    expect(html).toContain("All 4 rewards earned today");
    expect(html).not.toContain("Done for today");
  });

  it("the collapsed pill and the journey title use the cap when it is used up", () => {
    const app = readFileSync(join(__dirname, "..", "App.tsx"), "utf8");
    expect(app).toMatch(/dailyView && capReached\(dailyView\) \? capTitle\(dailyView\.rewardsPerPlayer\)/);
    const journey = readFileSync(join(__dirname, "JourneyMap.tsx"), "utf8");
    expect(journey).toMatch(/capped \? capTitle\(daily\.rewardsPerPlayer\)/);
    expect(journey).toMatch(/\{!capped && <ol className="journey__track"/);
  });
});
