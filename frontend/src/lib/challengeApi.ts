/**
 * The challenge API's shared request handling: error replies, and the codes the client acts on.
 * Every refusal carries a `code` (stable, for the client) and a `message` (for the player).
 */
import { NextResponse } from "next/server";

export type ChallengeErrorCode =
  | "bad_request" | "unavailable" | "not_found" | "signature" | "rate_limited"
  | "game_pending" | "not_a_game" | "not_your_game"
  | "expired" | "finished" | "taken" | "own_challenge" | "no_session" | "wrong_seed" | "too_early" | "busy";

export const NO_STORE = { "Cache-Control": "no-store" };

export function fail(status: number, code: ChallengeErrorCode, message: string) {
  return NextResponse.json({ code, message }, { status, headers: NO_STORE });
}

export const unavailable = () => fail(503, "unavailable", "Challenges are unavailable right now. Please try again in a few minutes.");

/** The player-facing reason a transaction isn't a usable game. */
export function gameProblemMessage(problem: string): { status: number; code: ChallengeErrorCode; message: string } {
  switch (problem) {
    case "not_found":
    case "pending":
      return { status: 409, code: "game_pending", message: "That game isn't confirmed on Celo yet. Try again in a moment." };
    case "reverted":
      return { status: 400, code: "not_a_game", message: "That transaction failed on Celo, so it didn't record a game." };
    case "out_of_range":
      return { status: 400, code: "not_a_game", message: "That game's score can't be used for a challenge." };
    default:
      return { status: 400, code: "not_a_game", message: "That transaction isn't a submitted BlockSlide game." };
  }
}
