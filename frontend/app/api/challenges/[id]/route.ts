import { NextRequest, NextResponse } from "next/server";
import { ID_RE, publicChallenge } from "../../../../src/lib/challenges";
import { readUsernames } from "../../../../src/lib/challengeChain";
import { getChallenge, getChallengeRedis } from "../../../../src/lib/challengeStore";
import { NO_STORE, fail, unavailable } from "../../../../src/lib/challengeApi";

/** GET /api/challenges/<id>: one challenge, with the players' usernames. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: NextRequest, { params }: { params: { id: string } }) {
  if (!ID_RE.test(params.id)) return fail(404, "not_found", "There's no challenge at this link.");
  const client = await getChallengeRedis();
  if (!client) return unavailable();
  try {
    const c = await getChallenge(client, params.id);
    if (!c) return fail(404, "not_found", "There's no challenge at this link.");
    const names = await readUsernames(c.opponent ? [c.challenger, c.opponent] : [c.challenger]);
    return NextResponse.json({ challenge: publicChallenge(c), names }, { headers: NO_STORE });
  } catch (e) {
    console.error("[challenges] read failed:", e instanceof Error ? e.message : e);
    return unavailable();
  }
}
