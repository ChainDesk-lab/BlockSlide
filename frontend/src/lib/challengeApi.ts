/**
 * The challenge API's shared request handling: error replies, and the codes the client acts on.
 * Every refusal carries a `code` (stable, for the client) and a `message` (for the player).
 */
import { NextResponse } from "next/server";
import { REPORT_LIMITS } from "./challenges";
import { hitLimit, type getChallengeRedis } from "./challengeStore";

type Redis = NonNullable<Awaited<ReturnType<typeof getChallengeRedis>>>;

export type ChallengeErrorCode =
  | "bad_request" | "unavailable" | "not_found" | "signature" | "rate_limited" | "slow_down"
  | "game_pending" | "not_a_game" | "not_your_game"
  | "expired" | "finished" | "taken" | "own_challenge" | "no_session" | "wrong_seed" | "too_early" | "busy";

export const NO_STORE = { "Cache-Control": "no-store" };

export function fail(status: number, code: ChallengeErrorCode, message: string, headers: Record<string, string> = {}) {
  return NextResponse.json({ code, message }, { status, headers: { ...NO_STORE, ...headers } });
}

/** The caller's IP for rate limits. On Vercel the platform sets x-forwarded-for, so a client can't choose it. */
export function clientIp(request: Request): string {
  return (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || request.headers.get("x-real-ip")?.trim() || "unknown";
}

/** The reply when accept or result requests come too fast (retryable: code slow_down, with Retry-After). */
export const slowDown = (retryAfterMs: number) =>
  fail(429, "slow_down", "Too many requests. Please wait a moment.", { "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) });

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

/** The 429 reply when this IP or this challenge has sent too many accept/result requests this minute; null otherwise. */
export async function overLimit(client: Redis, request: Request, id: string) {
  const { windowMs, perIp, perChallenge } = REPORT_LIMITS;
  const ip = await hitLimit(client, `ip:${clientIp(request)}`, perIp, windowMs);
  if (!ip.ok) return slowDown(ip.retryAfterMs);
  const one = await hitLimit(client, `c:${id}`, perChallenge, windowMs);
  return one.ok ? null : slowDown(one.retryAfterMs);
}
