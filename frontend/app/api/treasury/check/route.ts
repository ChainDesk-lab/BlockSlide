/**
 * Cron target (hourly, vercel.json): the treasury alert. Reads the treasury, compares free G$ with
 * TREASURY_ALERT_G (default 20,000 G$) and sends the owner a Telegram message (TELEGRAM_BOT_TOKEN,
 * TELEGRAM_CHAT_ID) when it goes low, once a day while it stays low, and when it recovers. The alert state is
 * kept in Redis, and only saved once the message is sent, so a failed send is retried on the next run.
 * Auth: `Authorization: Bearer ${CRON_SECRET}`; refuses everything when CRON_SECRET is unset.
 */
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getRedis } from "../../_lib/redis";
import { notifyOwner } from "../../../../src/lib/notify";
import { TREASURY_ALERT_KEY, alertMessage, alertThresholdWei, decideTreasuryAlert, parseAlertState, readTreasury, treasuryJson } from "../../../../src/lib/treasury";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 30;

function bearerMatches(header: string | null, secret: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7)), want = Buffer.from(secret);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "cron_secret_unset" }, { status: 503 });
  if (!bearerMatches(req.headers.get("authorization"), secret)) return NextResponse.json({ error: "unauthorised" }, { status: 401 });

  // Without saved state every hourly run would look like a new low, so no Redis means no message.
  const redis = await getRedis();
  if (!redis) return NextResponse.json({ error: "state_unavailable" }, { status: 503 });

  let reading;
  try {
    reading = await readTreasury();
  } catch (e) {
    return NextResponse.json({ error: "treasury_unavailable", detail: e instanceof Error ? e.message.slice(0, 200) : String(e) }, { status: 503 });
  }
  const now = Date.now();
  const threshold = alertThresholdWei();
  const prev = parseAlertState(await redis.get(TREASURY_ALERT_KEY));
  const { send, next } = decideTreasuryAlert(prev, reading.free, threshold, now);

  let notify: string | null = null;
  if (send) {
    notify = await notifyOwner(alertMessage(send, reading, threshold, send === "low" ? now : (prev?.since ?? null), now));
    if (notify === "sent") await redis.set(TREASURY_ALERT_KEY, JSON.stringify(next));
  } else if (!prev) {
    await redis.set(TREASURY_ALERT_KEY, JSON.stringify(next));
  }
  return NextResponse.json({ ...treasuryJson(reading, threshold, now), alert: send, notify, state: notify === "sent" || !send ? next : prev });
}
