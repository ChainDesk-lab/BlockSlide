import { NextRequest, NextResponse } from "next/server";
import { get } from "@vercel/blob";
import { getRedis } from "../../_lib/redis";
import { adminFromRequest } from "../../../../src/lib/adminSession";
import { issuedAtIsFresh, normalizeAddress } from "../../../../src/lib/referrals";
import { verifyWalletSignature } from "../../../../src/lib/referralStore";
import { xMessage } from "../../../../src/lib/xCampaign";
import { getEntry } from "../../../../src/lib/xCampaignStore";

/**
 * GET /api/xcampaign/screenshot?wallet=0x…
 * The screenshot of an X campaign entry. Served only through this route: the blob is private.
 * Allowed: an admin (Authorization: Bearer …), or the entry's own wallet, which signs xMessage and sends
 * X-Wallet, X-Issued and X-Signature headers.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const deny = (status: number, error: string) => NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: NextRequest) {
  const client = await getRedis();
  if (!client) return deny(503, "unavailable");
  const wallet = normalizeAddress(request.nextUrl.searchParams.get("wallet"));
  if (!wallet) return deny(400, "invalid wallet");

  const admin = await adminFromRequest(client, request.headers.get("authorization"));
  if (!admin) {
    const owner = normalizeAddress(request.headers.get("x-wallet"));
    const issuedAt = request.headers.get("x-issued");
    const signature = request.headers.get("x-signature");
    if (!owner || owner !== wallet || !issuedAtIsFresh(issuedAt, Date.now()) || !signature || !/^0x[0-9a-fA-F]+$/.test(signature)) return deny(401, "unauthorized");
    let valid = false;
    try { valid = await verifyWalletSignature(owner, xMessage(owner, issuedAt as string), signature as `0x${string}`); } catch { return deny(503, "unavailable"); }
    if (!valid) return deny(401, "unauthorized");
  }

  const entry = await getEntry(client, wallet);
  if (!entry) return deny(404, "not found");
  const result = await get(entry.screenshot, { access: "private" }).catch(() => null);
  if (!result || result.statusCode !== 200) return deny(404, "not found");
  return new NextResponse(result.stream, {
    headers: { "Content-Type": entry.mime, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
