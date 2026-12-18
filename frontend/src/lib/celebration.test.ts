import { describe, expect, it } from "vitest";
import {
  ALL_DONE_LINES, RECENT_LIMIT, STAGE_MOOD, TIER_LINES, celebrationLine, pickFresh, progressCopy, readRecent, rememberLines,
  submitStage, tierFor, type ProgressInput,
} from "./celebration";

describe("submitStage", () => {
  const ended = { gameEnded: true, error: null, isEmail: false } as const;

  it("no stage until the game ends", () => {
    expect(submitStage({ gameEnded: false, phase: "active", error: null, isEmail: false })).toBeNull();
  });

  it("email account skips the wallet step: submitting is already saving", () => {
    expect(submitStage({ ...ended, isEmail: true, phase: "submitting" })).toBe("saving");
  });

  it("wallet account: confirm in wallet while submitting, saving after the signature", () => {
    expect(submitStage({ ...ended, phase: "submitting" })).toBe("confirm-wallet");
    expect(submitStage({ ...ended, phase: "finalizing" })).toBe("saving");
    expect(submitStage({ ...ended, phase: "done" })).toBe("done");
  });

  it("a rejected signature is soft, anything else is an error", () => {
    expect(submitStage({ ...ended, phase: "active", error: "You rejected the transaction." })).toBe("rejected");
    expect(submitStage({ ...ended, phase: "active", error: "User denied request" })).toBe("rejected");
    expect(submitStage({ ...ended, phase: "active", error: "Network unavailable" })).toBe("error");
  });

  it("ready when the game ended and nothing has been tried", () => {
    expect(submitStage({ ...ended, phase: "active" })).toBe("ready");
  });
});

describe("tierFor", () => {
  it("best beats everything; then better than the last submit; else lower", () => {
    expect(tierFor(5000, 4000, 3000)).toBe("best");
    expect(tierFor(3500, 4000, 3000)).toBe("better");
    expect(tierFor(2500, 4000, 3000)).toBe("lower");
    expect(tierFor(2500, 4000, null)).toBe("lower");
  });

  it("a first ever score above zero is a best", () => {
    expect(tierFor(300, 0, null)).toBe("best");
    expect(tierFor(0, 0, null)).toBe("lower");
  });
});

describe("line pools", () => {
  it("at least 10 different lines per tier", () => {
    for (const tier of ["best", "better", "lower"] as const) {
      const texts = TIER_LINES[tier].map((l) => l.text);
      expect(new Set(texts).size).toBeGreaterThanOrEqual(10);
    }
  });

  it("best uses the flame or trophy, better the sparkle, lower the target", () => {
    expect(TIER_LINES.best.every((l) => l.icon === "flame" || l.icon === "trophy")).toBe(true);
    expect(TIER_LINES.better.every((l) => l.icon === "sparkle")).toBe(true);
    expect(TIER_LINES.lower.every((l) => l.icon === "target")).toBe(true);
  });

  it("best is wow, better is cheer (happy), lower is soft", () => {
    expect(TIER_LINES.best.every((l) => l.mood === "wow")).toBe(true);
    expect(TIER_LINES.better.every((l) => l.mood === "cheer")).toBe(true);
    expect(TIER_LINES.lower.every((l) => l.mood === "soft")).toBe(true);
  });
});

describe("no repeats", () => {
  it("picks never repeat any of the last RECENT_LIMIT lines, across many games", () => {
    const pool = TIER_LINES.best.map((l) => l.text);
    const shown: string[] = [];
    for (let game = 0; game < 200; game++) {
      const recent = shown.slice(-RECENT_LIMIT);
      const text = pickFresh(pool, recent, game * 7 + 3);
      expect(recent).not.toContain(text);
      shown.push(text);
    }
  });

  it("falls back to the whole pool only when every line is recent", () => {
    expect(pickFresh(["a", "b"], ["a", "b"], 0)).toBe("a");
  });

  it("device memory is empty without a window (node tests) and never throws", () => {
    expect(readRecent()).toEqual([]);
    expect(() => rememberLines(["x"])).not.toThrow();
  });
});

describe("progressCopy", () => {
  const base: ProgressInput = {
    verified: true, score: 1200, minScore: 500, rewardG: 25, rewardsPerPlayer: 4, rewardsLeft: 4,
    gamesToday: 4, gamesPerReward: 7, earnedG: null, known: true,
  };
  const copy = (o: Partial<ProgressInput>) => progressCopy({ ...base, ...o }, 0, []);

  it("3 more games to your 25 G$, with 4 of 7 segments filled", () => {
    const c = copy({ gamesToday: 4 });
    expect(c.text).toBe("3 more games to your 25 G$");
    expect(c.kind).toBe("more");
    expect([c.filled, c.total]).toEqual([4, 7]);
  });

  it("one game away", () => {
    const c = copy({ gamesToday: 6 });
    expect(c.kind).toBe("one");
    expect(["Just 1 more game for 25 G$!", "1 more game and the 25 G$ is yours!"]).toContain(c.text);
  });

  it("earned: reward unlocked copy, claimed on the profile, the bar full", () => {
    const c = copy({ earnedG: 25, gamesToday: 7 });
    expect(c).toMatchObject({ kind: "earned", icon: "coin", text: "Reward unlocked! 25 G$ is ready to claim", filled: 7 });
  });

  it("under 500: the threshold line", () => {
    expect(copy({ score: 300 }).text).toBe("Score 500+ to count toward your 25 G$");
  });

  it("not verified: shield icon and the verify line", () => {
    expect(copy({ verified: false })).toMatchObject({ kind: "unverified", icon: "shield", text: "Verify to start earning 25 G$ rewards" });
  });

  it("all rewards done: moon and the see-you-tomorrow line", () => {
    expect(copy({ rewardsLeft: 0, gamesToday: 14 })).toMatchObject({
      kind: "all", icon: "moon", text: "All 4 rewards earned today. See you tomorrow!",
    });
  });

  it("unknown chain state: neutral line, no numbers", () => {
    expect(copy({ known: false }).kind).toBe("unknown");
  });
});

describe("all-done line and mood", () => {
  it("the all-done pool never mentions earning", () => {
    for (const l of ALL_DONE_LINES) {
      expect(l.text).not.toMatch(/reward|earn|G\$/i);
    }
    expect(ALL_DONE_LINES.length).toBeGreaterThanOrEqual(8);
  });

  it("celebrationLine uses the all-done pool when allDone, the tier pool otherwise", () => {
    const done = celebrationLine({ tier: "lower", allDone: true, recent: [], seed: 3 });
    expect(ALL_DONE_LINES.map((l) => l.text)).toContain(done.text);
    const tier = celebrationLine({ tier: "lower", allDone: false, recent: [], seed: 3 });
    expect(TIER_LINES.lower.map((l) => l.text)).toContain(tier.text);
  });

  it("ready is happy (cheer); saving and confirm use the focused face", () => {
    expect(STAGE_MOOD.ready).toBe("cheer");
    expect(STAGE_MOOD["confirm-wallet"]).toBe("focus");
    expect(STAGE_MOOD.saving).toBe("focus");
  });
});
