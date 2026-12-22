import { previewWritesGuard } from "../../../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import type { Hash } from "viem";
import { BYTES32_RE, ID_RE, applyGame, publicChallenge } from "../../../../../src/lib/challenges";
import { readSubmittedGame } from "../../../../../src/lib/challengeChain";
import { getChallenge, getChallengeRedis, saveChallenge, withChallengeLock } from "../../../../../src/lib/challengeStore";
import { NO_STORE, fail, gameProblemMessage, overLimit, unavailable } from "../../../../../src/lib/challengeApi";
import { CHALLENGES_ENABLED, challengesOffResponse } from "../../../../../src/lib/challengeFlag";

/**
 * POST /api/challenges/<id>/result { txHash }: records the opponent's game. The transaction must be
 * a successful submitScore on the challenge seed, sent by the opponent (or, before anyone accepted,
 * by any wallet but the challenger, who then becomes the opponent), mined between the challenge's
 * creation and its expiry: challenges.applyGame, the same rules the server's own scan of Celo applies
 * (challengeScan.ts). The first such game in block order is the result. No signature: the transaction itself
 * proves who played, so anyone may report it. Rate-limited like accept.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function POST_impl(request: NextRequest, { params }: { params: { id: string } }) {
  if (!CHALLENGES_ENABLED) return challengesOffResponse();
  if (!ID_RE.test(params.id)) return fail(404, "not_found", "There's no challenge at this link.");
  const body = (await request.json().catch(() => ({}))) as { txHash?: string };
  if (!body.txHash || !BYTES32_RE.test(body.txHash)) return fail(400, "bad_request", "Which game? Send its transaction hash.");
  const txHash = body.txHash.toLowerCase() as Hash;
  const client = await getChallengeRedis();
  if (!client) return unavailable();

  try {
    const limited = await overLimit(client, request, params.id);
    if (limited) return limited;
    const out = await withChallengeLock(client, params.id, async () => {
      const c = await getChallenge(client, params.id);
      if (!c) return fail(404, "not_found", "There's no challenge at this link.");
      if (c.result?.tx === txHash) return NextResponse.json({ challenge: publicChallenge(c) }, { headers: NO_STORE });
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
      const v = applyGame(c, game);
      if (!v.ok) return fail(v.status, v.code, v.message);
      if (v.changed) await saveChallenge(client, v.record, v.newOpponent);
      return NextResponse.json({ challenge: publicChallenge(v.record) }, { headers: NO_STORE });
    });
    return out === "busy" ? fail(409, "busy", "This challenge is being updated. Try again in a moment.") : out;
  } catch (e) {
    console.error("[challenges] result failed:", e instanceof Error ? e.message : e);
    return unavailable();
  }
}

export const POST = previewWritesGuard(POST_impl);
