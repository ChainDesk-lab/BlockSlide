// What Pip says after a game: the mood and one line of progress, worded in a few varied ways.
import type { PipMood } from "./gameFeel";

export interface PipMessageInput {
  score: number;
  /** Contract minimum for a game to count (500). */
  minScore: number;
  verified: boolean;
  /** This game has been submitted on-chain (so the chain already counts it). */
  submitted: boolean;
  /** This submit paid the daily reward (G$), or null. */
  paidG: number | null;
  /** Qualifying games today per the chain (submitted games only). */
  gamesToday: number;
  gamesPerReward: number;
  rewardG: number;
  rewardsLeft: number;
  rewardsPerPlayer: number;
  newBest: boolean;
  won: boolean;
  highestTile: number;
}

export interface PipMessage {
  mood: PipMood;
  text: string;
}

type Rng = () => number;

function pick<T>(items: T[], rng: Rng): T {
  return items[Math.min(items.length - 1, Math.floor(rng() * items.length))];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Chooses Pip's mood and line for a finished game. `rng` is injectable for tests. */
export function pipMessage(i: PipMessageInput, rng: Rng = Math.random): PipMessage {
  const gpr = Math.max(1, i.gamesPerReward);

  if (i.paidG !== null) {
    const next = gpr - (i.gamesToday % gpr);
    return {
      mood: "wow",
      text: pick([
        `You did it! +${i.paidG} G$ 🎉 Next reward in ${plural(next, "game")}.`,
        `+${i.paidG} G$ 🎉 Reward unlocked. ${plural(next, "more game")} for the next one.`,
      ], rng),
    };
  }

  if (!i.verified) {
    return { mood: "soft", text: "Verify your identity to count toward today's reward." };
  }

  if (i.score < i.minScore) {
    return { mood: "soft", text: `Score ${i.minScore}+ to count toward today's reward.` };
  }

  if (i.rewardsLeft <= 0) {
    return { mood: "soft", text: `All ${i.rewardsPerPlayer} rewards earned today. Come back tomorrow!` };
  }

  // Games until the next reward, counting this game if it isn't submitted yet.
  const effective = i.gamesToday + (i.submitted ? 0 : 1);
  const left = (gpr - (effective % gpr)) % gpr;
  const rg = i.rewardG;
  const mood: PipMood = i.won || i.highestTile >= 1024 ? "wow" : i.newBest ? "cheer" : "focus";

  if (left === 0) {
    return { mood, text: pick([`That completes a reward! Submit to claim ${rg} G$ 🎯`, `Cycle complete. Submit this run to claim ${rg} G$ 🎯`], rng) };
  }
  if (left === 1) {
    return { mood, text: pick([`1 more game and the ${rg} G$ is yours!`, `One more game to your ${rg} G$ 🎯`, `Just 1 more game for ${rg} G$`], rng) };
  }
  return {
    mood,
    text: pick([
      `Nice one! ${plural(left, "more game")} to your ${rg} G$ 🎯`,
      `Good run. ${left} games left until ${rg} G$.`,
      `Nice! ${plural(left, "more game")} and ${rg} G$ is yours.`,
    ], rng),
  };
}
