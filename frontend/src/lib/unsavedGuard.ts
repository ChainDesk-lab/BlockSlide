/**
 * The unsaved-game guard. A finished game that was never submitted is lost unless the player saves it, so starting
 * a new game from New Game (or Play again from the journey) asks first. Pure: App decides when to open the guard.
 */
import type { SubmitStage } from "./celebration";

/** The stages where the finished game is not yet on-chain. The done stage and any saving stage are not unsaved. */
const UNSAVED_STAGES: readonly SubmitStage[] = ["ready", "rejected", "error"];

/** True when a game has ended and its score is still waiting to be submitted. */
export function hasUnsavedGame(gameEnded: boolean, stage: SubmitStage | null): boolean {
  return gameEnded && stage !== null && UNSAVED_STAGES.includes(stage);
}

/** The guard's copy. The reward amount is the daily reward size (G$) the game would have counted toward. */
export function unsavedGuardCopy(rewardG: number): { body: string; submit: string; discard: string } {
  return {
    body: `Your last game isn't saved. It won't count toward your ${rewardG} G$.`,
    submit: "Submit it",
    discard: "Discard",
  };
}
