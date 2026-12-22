import { previewWritesGuard } from "../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import type { Address, Hash, Hex } from "viem";
import { ADDRESS_RE, BYTES32_RE, CHALLENGE_TTL_MS, challengeCreateMessage, challengePath, MAX_CREATES_PER_WINDOW, newChallengeId, PROFILE_LIMIT, publicChallenge, wantsScan, type ChallengeRecord } from "../../../src/lib/challenges";
import { readSubmittedGame, readUsernames } from "../../../src/lib/challengeChain";
import {
  claimSignature, countCreation, creationsSoFar, getChallenge, getChallengeRedis, listChallenges, releaseSignature, saveNewChallenge,
} from "../../../src/lib/challengeStore";
import { NO_STORE, fail, gameProblemMessage, unavailable } from "../../../src/lib/challengeApi";
import { scanQuietly } from "../../../src/lib/challengeScan";
import { issuedAtIsFresh } from "../../../src/lib/referrals";
import { verifyWalletSignature } from "../../../src/lib/referralStore";
import { CHALLENGES_ENABLED, challengesOffResponse } from "../../../src/lib/challengeFlag";

/**
 * POST /api/challenges: create a challenge from one of the caller's submitted games.
 * GET  /api/challenges?address=0x…: that wallet's recent challenges, for its profile.
 * Rules: docs/design/CHALLENGES.md.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function POST_impl(request: NextRequest) {
  if (!CHALLENGES_ENABLED) return challengesOffResponse();
  const body = (await request.json().catch(() => ({}))) as { address?: string; gameTx?: string; issuedAt?: string; signature?: string };
  const { address, gameTx, signature } = body;
  if (!address || !ADDRESS_RE.test(address) || !gameTx || !BYTES32_RE.test(gameTx) || typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    return fail(400, "bad_request", "That request is missing something. Please try again.");
  }
  const now = Date.now();
  if (!issuedAtIsFresh(body.issuedAt, now)) return fail(401, "signature", "That signature has expired. Please sign again.");

  let valid = false;
  try {
    valid = await verifyWalletSignature(address, challengeCreateMessage(address, gameTx, body.issuedAt as string), signature as Hex);
  } catch (e) {
    console.warn("[challenges] signature check failed:", e instanceof Error ? e.message : e);
    return unavailable();
  }
  if (!valid) return fail(401, "signature", "That signature doesn't match your wallet.");

  const client = await getChallengeRedis();
  if (!client) return unavailable();
  const player = address.toLowerCase() as Address;

  // The same signature sent twice (a retry or a replay) gets the challenge it already made.
  const id = newChallengeId();
  let claimed: string | null;
  try {
    claimed = await claimSignature(client, signature as Hex, id);
  } catch {
    return unavailable();
  }
  if (claimed) {
    const existing = await getChallenge(client, claimed).catch(() => null);
    if (existing) return NextResponse.json({ challenge: publicChallenge(existing), path: challengePath(existing) }, { headers: NO_STORE });
    return fail(409, "busy", "That challenge is still being created. Try again in a moment.");
  }

  try {
    if ((await creationsSoFar(client, player)) >= MAX_CREATES_PER_WINDOW) {
      await releaseSignature(client, signature as Hex);
      return fail(429, "rate_limited", `You can create up to ${MAX_CREATES_PER_WINDOW} challenges a day. Try again tomorrow.`);
    }
    let game;
    try {
      game = await readSubmittedGame(gameTx as Hash);
    } catch (e) {
      console.warn("[challenges] game read failed:", e instanceof Error ? e.message : e);
      await releaseSignature(client, signature as Hex);
      return fail(503, "unavailable", "Couldn't read your game from Celo right now. Please try again.");
    }
    if (typeof game === "string") {
      await releaseSignature(client, signature as Hex);
      const p = gameProblemMessage(game);
      return fail(p.status, p.code, p.message);
    }
    if (game.player !== player) {
      await releaseSignature(client, signature as Hex);
      return fail(403, "not_your_game", "That game was played by another wallet. You can only challenge with your own games.");
    }
    const record: ChallengeRecord = {
      v: 1, id, challenger: player, seed: game.seed, score: game.score, highestTile: game.highestTile, moveCount: game.moveCount,
      gameTx: game.tx, gameBlock: game.block, gameAt: game.at,
      createdAt: now, expiresAt: now + CHALLENGE_TTL_MS, opponent: null, acceptedAt: null, result: null,
    };
    await saveNewChallenge(client, record);
    await countCreation(client, player);
    return NextResponse.json({ challenge: publicChallenge(record), path: challengePath(record) }, { status: 201, headers: NO_STORE });
  } catch (e) {
    console.error("[challenges] create failed:", e instanceof Error ? e.message : e);
    await releaseSignature(client, signature as Hex).catch(() => {});
    return unavailable();
  }
}

export async function GET(request: NextRequest) {
  if (!CHALLENGES_ENABLED) return challengesOffResponse();
  const address = request.nextUrl.searchParams.get("address");
  if (!address || !ADDRESS_RE.test(address)) return fail(400, "bad_request", "Which wallet? Pass ?address=0x…");
  const client = await getChallengeRedis();
  if (!client) return unavailable();
  try {
    let list = await listChallenges(client, address, PROFILE_LIMIT);
    // A challenge still waiting for its result: let the server look on Celo first (challengeScan.ts).
    if (list.some((c) => wantsScan(c)) && (await scanQuietly(client))?.recorded.length) list = await listChallenges(client, address, PROFILE_LIMIT);
    const names = await readUsernames(list.flatMap((c) => (c.opponent ? [c.challenger, c.opponent] : [c.challenger])));
    return NextResponse.json({ challenges: list.map(publicChallenge), names }, { headers: NO_STORE });
  } catch (e) {
    console.error("[challenges] list failed:", e instanceof Error ? e.message : e);
    return unavailable();
  }
}

export const POST = previewWritesGuard(POST_impl);
