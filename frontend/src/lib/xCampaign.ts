/**
 * The X campaign's rules (pure). Redis and blob work are in app/api/xcampaign; config in src/config/campaigns.ts.
 */
import type { XCampaign } from "../config/campaigns";

/** How many entries the pool pays for: poolG / rewardG (5,000 / 100 = 50). */
export const maxApprovals = (c: XCampaign): number => Math.floor(c.poolG / c.rewardG);

export const xCampaignOpen = (c: XCampaign, now: number): boolean => now >= Date.parse(c.startsAt) && now < Date.parse(c.endsAt);

const HOSTS = new Set(["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]);
const POST_PATH = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})\/?$/;

export type PostUrlCheck = { ok: true; statusId: string; url: string } | { ok: false; error: string };

/** An x.com or twitter.com link to a post (/user/status/id). The canonical form is returned. */
export function parsePostUrl(raw: unknown): PostUrlCheck {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { ok: false, error: "Paste the link to your X post." };
  let u: URL;
  try { u = new URL(text); } catch { return { ok: false, error: "That isn't a web link. Paste the link to your X post." }; }
  if (u.protocol !== "https:" || !HOSTS.has(u.hostname.toLowerCase())) {
    return { ok: false, error: "The link must be an x.com or twitter.com post." };
  }
  const m = POST_PATH.exec(u.pathname);
  if (!m) return { ok: false, error: "The link must go to a post, like x.com/you/status/1234567890." };
  return { ok: true, statusId: m[2], url: `https://x.com/${m[1]}/status/${m[2]}` };
}

export type ImageKind = { ext: "png" | "jpg"; mime: "image/png" | "image/jpeg" };

/** PNG or JPEG by its first bytes. The browser's file type is not trusted. */
export function sniffImage(bytes: Uint8Array): ImageKind | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return { ext: "png", mime: "image/png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  return null;
}

/** The message a player signs to send or fetch their X campaign entry. */
export function xMessage(address: string, issuedAt: string): string {
  return `BlockSlide: X campaign\nWallet: ${address.toLowerCase()}\nIssued: ${issuedAt}`;
}

/** Entries that count against the pool (rejected ones don't). */
export function countedEntries(statuses: Array<"pending" | "approved" | "rejected">): number {
  return statuses.filter((s) => s !== "rejected").length;
}
