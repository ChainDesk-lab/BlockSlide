import { previewWritesGuard } from "../_lib/previewGuard";
import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { getRedis } from "../_lib/redis";
import { getVerifications } from "../_lib/verification";
import { X_CAMPAIGN } from "../../../src/config/campaigns";
import { countedEntries, maxApprovals, parsePostUrl, sniffImage, xCampaignOpen, xMessage } from "../../../src/lib/xCampaign";
import { issuedAtIsFresh, normalizeAddress } from "../../../src/lib/referrals";
import { claimEntry, claimPost, getEntry, listEntries, postOwner, releasePost, replaceRejected, type XEntry } from "../../../src/lib/xCampaignStore";
import { playerView } from "../../../src/lib/xCampaignView";
import { verifyWalletSignature, withLock } from "../../../src/lib/referralStore";

/**
 * The X campaign (config: src/config/campaigns.ts).
 *
 * GET  /api/xcampaign[?address=0x…]  campaign state; with an address, that wallet's entry status and reason.
 * POST /api/xcampaign (multipart: address, issuedAt, signature, postUrl, screenshot)
 *      one entry per wallet, one per post link. Verified GoodDollar players only (isWhitelisted). The wallet
 *      signs xMessage. The screenshot is PNG or JPEG by its bytes, at most maxBytes; stored as a private blob.
 *      A rejected entry can be sent again. Approval (admin) creates the pending payout.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function GET(request: NextRequest) {
  const address = request.nextUrl.searchParams.get("address");
  const wallet = address ? normalizeAddress(address) : null;
  if (address && !wallet) return json({ error: "invalid address" }, 400);
  const client = await getRedis();
  const now = Date.now();
  const entries = client ? await listEntries(client) : null;
  const counted = entries ? countedEntries(entries.map((e) => e.status)) : null;
  const mine = client && wallet ? await playerView(client, await getEntry(client, wallet)) : null;
  return json({
    open: xCampaignOpen(X_CAMPAIGN, now),
    startsAt: X_CAMPAIGN.startsAt,
    endsAt: X_CAMPAIGN.endsAt,
    rewardG: X_CAMPAIGN.rewardG,
    slotsLeft: counted === null ? null : Math.max(0, maxApprovals(X_CAMPAIGN) - counted),
    mine,
  });
}

async function POST_impl(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  if (!form) return json({ error: "invalid request" }, 400);
  const address = normalizeAddress(form.get("address"));
  const issuedAt = form.get("issuedAt");
  const signature = form.get("signature");
  if (!address || typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) return json({ error: "invalid request" }, 400);
  const now = Date.now();
  if (!issuedAtIsFresh(issuedAt, now)) return json({ error: "expired", message: "That signature has expired. Please sign again." }, 401);
  let valid = false;
  try {
    valid = await verifyWalletSignature(address, xMessage(address, issuedAt as string), signature as `0x${string}`);
  } catch (e) {
    console.warn("[xcampaign] signature check failed:", e instanceof Error ? e.message : e);
    return json({ error: "unavailable", message: "Couldn't check the signature right now." }, 503);
  }
  if (!valid) return json({ error: "bad signature" }, 401);
  if (!xCampaignOpen(X_CAMPAIGN, now)) return json({ error: "closed", message: "The X campaign isn't open right now." }, 403);

  const verified = (await getVerifications([address]))[address];
  if (verified === null || verified === undefined) return json({ error: "unavailable", message: "Couldn't check your verification right now. Try again in a moment." }, 503);
  if (!verified) return json({ error: "not verified", message: "The X campaign is for verified GoodDollar players." }, 403);

  const post = parsePostUrl(form.get("postUrl"));
  if (!post.ok) return json({ error: "invalid post", message: post.error }, 400);

  const file = form.get("screenshot");
  if (!(file instanceof File) || file.size === 0) return json({ error: "invalid screenshot", message: "Add a screenshot of your post." }, 400);
  if (file.size > X_CAMPAIGN.maxBytes) return json({ error: "too large", message: "The screenshot is over 2 MB. Choose a smaller image." }, 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind) return json({ error: "invalid screenshot", message: "The screenshot must be a PNG or JPEG image." }, 400);

  const client = await getRedis();
  if (!client) return json({ error: "unavailable" }, 503);
  // One submit or replace per wallet at a time: the check-then-save below must not race a second request.
  const result = await withLock(client, `xcampaign:${address}`, async () => {
    const all = await listEntries(client);
    if (countedEntries(all.map((e) => e.status)) >= maxApprovals(X_CAMPAIGN)) {
      return json({ error: "closed", message: "The X campaign pool is used up." }, 403);
    }
    const existing = await getEntry(client, address);
    if (existing && existing.status !== "rejected") return json({ error: "already sent", message: "You've already sent your X post." }, 409);

    const owner = await postOwner(client, post.statusId);
    if (owner && owner !== address) return json({ error: "post used", message: "That post has already been sent by another player." }, 409);
    if (!owner && !(await claimPost(client, post.statusId, address))) {
      return json({ error: "post used", message: "That post has already been sent by another player." }, 409);
    }

    let pathname: string;
    try {
      const blob = await put(`xcampaign/${address}/screenshot.${kind.ext}`, Buffer.from(bytes), { access: "private", contentType: kind.mime, addRandomSuffix: true });
      pathname = blob.pathname;
    } catch (e) {
      console.warn("[xcampaign] screenshot upload failed:", e instanceof Error ? e.message : e);
      if (!owner) await releasePost(client, post.statusId);
      return json({ error: "unavailable", message: "Couldn't save your screenshot. Try again in a moment." }, 503);
    }

    const entry: XEntry = { wallet: address, postUrl: post.url, statusId: post.statusId, screenshot: pathname, mime: kind.mime, status: "pending", createdAt: now };
    const saved = existing ? await replaceRejected(client, entry) : await claimEntry(client, entry);
    if (!saved) {
      await releasePost(client, post.statusId);
      return json({ error: "already sent", message: "You've already sent your X post." }, 409);
    }
    return json({ ok: true, status: "pending" });
  });
  if (result === "busy") return json({ error: "busy", message: "Your post is already being saved. Try again in a moment." }, 409);
  return result;
}

export const POST = previewWritesGuard(POST_impl);
