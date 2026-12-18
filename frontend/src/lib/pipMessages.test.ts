import { describe, expect, it } from "vitest";
import { pipMessage, type PipMessageInput } from "./pipMessages";

const base: PipMessageInput = {
  score: 1200, minScore: 500, verified: true, submitted: false, paidG: null, gamesToday: 3, gamesPerReward: 7,
  rewardG: 25, rewardsLeft: 4, rewardsPerPlayer: 4, newBest: false, won: false, highestTile: 256,
};
const first = () => 0; // always the first wording

describe("pipMessage", () => {
  it("a finished unsubmitted game counts toward the next reward: 3 done -> 3 more after this one", () => {
    const m = pipMessage({ ...base, gamesToday: 3 }, first);
    expect(m.text).toBe("Nice one! 3 more games to your 25 G$ 🎯");
    expect(m.mood).toBe("focus");
  });

  it("one game away", () => {
    expect(pipMessage({ ...base, gamesToday: 5 }, first).text).toBe("1 more game and the 25 G$ is yours!");
  });

  it("this game completes the cycle: submit to claim", () => {
    expect(pipMessage({ ...base, gamesToday: 6 }, first).text).toBe("That completes a reward! Submit to claim 25 G$ 🎯");
  });

  it("paid by this submit: wow, +25 G$, next reward in N games", () => {
    const m = pipMessage({ ...base, submitted: true, paidG: 25, gamesToday: 7 }, first);
    expect(m.mood).toBe("wow");
    expect(m.text).toBe("You did it! +25 G$ 🎉 Next reward in 7 games.");
    expect(pipMessage({ ...base, submitted: true, paidG: 25, gamesToday: 8 }, first).text).toContain("Next reward in 6 games");
  });

  it("under the minimum score and unverified get their notes", () => {
    expect(pipMessage({ ...base, score: 300 }, first).text).toBe("Score 500+ to count toward today's reward.");
    expect(pipMessage({ ...base, verified: false }, first).text).toMatch(/Verify your identity/);
  });

  it("all rewards earned today", () => {
    expect(pipMessage({ ...base, rewardsLeft: 0, gamesToday: 14 }, first).text).toBe("All 4 rewards earned today. Come back tomorrow!");
  });

  it("a big merge or a new best sets the mood", () => {
    expect(pipMessage({ ...base, highestTile: 1024 }, first).mood).toBe("wow");
    expect(pipMessage({ ...base, newBest: true }, first).mood).toBe("cheer");
  });

  it("varies the wording across calls", () => {
    const seen = new Set([0, 0.5, 0.99].map((r) => pipMessage({ ...base, gamesToday: 2 }, () => r).text));
    expect(seen.size).toBe(3);
  });
});
