import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Every user-facing file this PR touches. The UI must have no emoji: icons are SVG.
const FILES = [
  "components/GameOverSheet.tsx",
  "components/FeelFx.tsx",
  "components/ChristmasPip.tsx",
  "components/JourneyMap.tsx",
  "components/Pip.tsx",
  "components/ScoreGain.tsx",
  "components/icons.tsx",
  "lib/celebration.ts",
  "lib/gameFeel.ts",
  "lib/dailyReward.ts",
  "hooks/useDailyRewards.ts",
  "App.tsx",
];

const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Presentation}/u;

describe("no emoji in user-facing copy", () => {
  for (const f of FILES) {
    it(`${f} has no emoji`, () => {
      const src = readFileSync(join(__dirname, "..", f), "utf8");
      const hits = src.split("\n").map((line, i) => ({ line, n: i + 1 })).filter((x) => EMOJI.test(x.line));
      expect(hits.map((h) => `${f}:${h.n}: ${h.line.trim()}`)).toEqual([]);
    });
  }
});
