import { previewWritesGuard } from "../../../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import type { Address } from "viem";
import { ADDRESS_RE, ID_RE, SESSION_TIMEOUT_MS, publicChallenge, seedHashOf } from "../../../../../src/lib/challenges";
import { readSession } from "../../../../../src/lib/challengeChain";
import { getChallenge, getChallengeRedis, saveChallenge, withChallengeLock } from "../../../../../src/lib/challengeStore";
import { NO_STORE, fail, overLimit, unavailable } from "../../../../../src/lib/challengeApi";
import { CHALLENGES_ENABLED, challengesOffResponse } from "../../../../../src/lib/challengeFlag";

/**
 * POST /api/challenges/<id>/accept { address }: makes `address` the opponent. No signature: the
 * proof is the wallet's own on-chain session, live and committed to the challenge seed, which only
 * that wallet can have started. The first such wallet takes the challenge. Rate-limited per IP and per
 * challenge (REPORT_LIMITS), since each request reads Celo.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function POST_impl(request: NextRequest, { params }: { params: { id: string } }) {
  if (!CHALLENGES_ENABLED) return challengesOffResponse();
  if (!ID_RE.test(params.id)) return fail(404, "not_found", "There's no challenge at this link.");
  const body = (await request.json().catch(() => ({}))) as { address?: string };
  if (!body.address || !ADDRESS_RE.test(body.address)) return fail(400, "bad_request", "Which wallet is playing?");
  const player = body.address.toLowerCase() as Address;
  const client = await getChallengeRedis();
  if (!client) return unavailable();

  try {
    const limited = await overLimit(client, request, params.id);
    if (limited) return limited;
    const out = await withChallengeLock(client, params.id, async () => {
      const c = await getChallenge(client, params.id);
      if (!c) return fail(404, "not_found", "There's no challenge at this link.");
      const now = Date.now();
      if (c.result) return fail(409, "finished", "This challenge has already been played.");
      if (now > c.expiresAt) return fail(410, "expired", "This challenge has expired.");
      if (player === c.challenger) return fail(403, "own_challenge", "You can't take your own challenge. Share the link with a friend.");
      if (c.opponent) {
        if (c.opponent === player) return NextResponse.json({ challenge: publicChallenge(c) }, { headers: NO_STORE });
        return fail(409, "taken", "Someone else is already playing this challenge.");
      }
      let session;
      try {
        session = await readSession(player);
      } catch (e) {
        console.warn("[challenges] session read failed:", e instanceof Error ? e.message : e);
        return fail(503, "unavailable", "Couldn't read your game from Celo right now. Please try again.");
      }
      const live = session.active && now <= Number(session.startTime) * 1000 + SESSION_TIMEOUT_MS;
      if (!live || session.seedHash.toLowerCase() !== seedHashOf(c.seed).toLowerCase()) {
        return fail(409, "no_session", "Your challenge game isn't on Celo yet. Start it, then try again.");
      }
      const updated = { ...c, opponent: player, acceptedAt: now };
      await saveChallenge(client, updated, true);
      return NextResponse.json({ challenge: publicChallenge(updated) }, { headers: NO_STORE });
    });
    return out === "busy" ? fail(409, "busy", "This challenge is being updated. Try again in a moment.") : out;
  } catch (e) {
    console.error("[challenges] accept failed:", e instanceof Error ? e.message : e);
    return unavailable();
  }
}

export const POST = previewWritesGuard(POST_impl);
