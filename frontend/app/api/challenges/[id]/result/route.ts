import { NextRequest, NextResponse } from "next/server";
import type { Hash } from "viem";
import { BYTES32_RE, ID_RE, publicChallenge } from "../../../../../src/lib/challenges";
import { readSubmittedGame } from "../../../../../src/lib/challengeChain";
import { getChallenge, getChallengeRedis, saveChallenge, withChallengeLock } from "../../../../../src/lib/challengeStore";
import { NO_STORE, fail, gameProblemMessage, unavailable } from "../../../../../src/lib/challengeApi";

/**
 * POST /api/challenges/<id>/result { txHash }: records the opponent's game. The transaction must be
 * a successful submitScore on the challenge seed, sent by the opponent (or, before anyone accepted,
 * by any wallet but the challenger, who then becomes the opponent), mined between the challenge's
 * creation and its expiry. The first recorded game is the result. No signature: the transaction
 * itself proves who played, so anyone may report it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Block times have 1 s resolution and the server clock may drift; allow this much before creation. */
const CLOCK_SLACK_MS = 60_000;

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  if (!ID_RE.test(params.id)) return fail(404, "not_found", "There's no challenge at this link.");
  const body = (await request.json().catch(() => ({}))) as { txHash?: string };
  if (!body.txHash || !BYTES32_RE.test(body.txHash)) return fail(400, "bad_request", "Which game? Send its transaction hash.");
  const txHash = body.txHash.toLowerCase() as Hash;
  const client = await getChallengeRedis();
  if (!client) return unavailable();

  try {
    const out = await withChallengeLock(client, params.id, async () => {
      const c = await getChallenge(client, params.id);
      if (!c) return fail(404, "not_found", "There's no challenge at this link.");
      if (c.result) {
        if (c.result.tx === txHash) return NextResponse.json({ challenge: publicChallenge(c) }, { headers: NO_STORE });
        return fail(409, "finished", "This challenge already has a result.");
      }
      let game;
      try {
        game = await readSubmittedGame(txHash);
      } catch (e) {
        console.warn("[challenges] result read failed:", e instanceof Error ? e.message : e);
        return fail(503, "unavailable", "Couldn't read that game from Celo right now. Please try again.");
      }
      if (typeof game === "string") {
        const p = gameProblemMessage(game);
        return fail(p.status, p.code, p.message);
      }
      if (game.seed !== c.seed.toLowerCase()) return fail(400, "wrong_seed", "That game wasn't played on this challenge's board.");
      if (game.player === c.challenger) return fail(403, "own_challenge", "The challenger's own games don't count as a result.");
      if (c.opponent && game.player !== c.opponent) return fail(409, "taken", "Someone else is playing this challenge.");
      if (game.at < c.createdAt - CLOCK_SLACK_MS) return fail(400, "too_early", "That game was played before this challenge was made.");
      if (game.at > c.expiresAt) return fail(410, "expired", "That game finished after the challenge expired. It still counts as a normal game.");
      const newOpponent = !c.opponent;
      const updated = {
        ...c,
        opponent: game.player,
        acceptedAt: c.acceptedAt ?? game.at,
        result: { score: game.score, highestTile: game.highestTile, moveCount: game.moveCount, tx: game.tx, block: game.block, at: game.at },
      };
      await saveChallenge(client, updated, newOpponent);
      return NextResponse.json({ challenge: publicChallenge(updated) }, { headers: NO_STORE });
    });
    return out === "busy" ? fail(409, "busy", "This challenge is being updated. Try again in a moment.") : out;
  } catch (e) {
    console.error("[challenges] result failed:", e instanceof Error ? e.message : e);
    return unavailable();
  }
}
