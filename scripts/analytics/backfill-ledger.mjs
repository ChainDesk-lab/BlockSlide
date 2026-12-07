#!/usr/bin/env node
/**
 * Backfills the G$ ledger (frontend/src/lib/ledger) on a deployment by calling its refresh route
 * until the scan reaches the chain head. Each call reads a bounded range from the checkpoint
 * forward (from the game contract's deployment block on the first call), so it is safe to stop and
 * rerun at any time: events are keyed by block and log index and are never counted twice.
 *
 * Usage:
 *   CRON_SECRET=… node scripts/analytics/backfill-ledger.mjs https://<deployment>
 *
 * Optional:
 *   VERCEL_BYPASS=…   Vercel "Protection Bypass for Automation" secret, for SSO-protected previews
 *   MAX_CALLS=200     stop after this many calls
 *
 * Reads nothing secret from disk and prints no secrets. Writes only the ledger keys (ledger:v1:*)
 * through the app's own route.
 */
const base = process.argv[2];
const secret = process.env.CRON_SECRET;
if (!base || !secret) {
  console.error("usage: CRON_SECRET=… node scripts/analytics/backfill-ledger.mjs https://<deployment>");
  process.exit(2);
}
const maxCalls = Number(process.env.MAX_CALLS ?? 200);
const headers = { Authorization: `Bearer ${secret}` };
if (process.env.VERCEL_BYPASS) headers["x-vercel-protection-bypass"] = process.env.VERCEL_BYPASS;

const url = new URL("/api/ledger/refresh", base).toString();
let stalls = 0;
for (let call = 1; call <= maxCalls; call++) {
  const started = Date.now();
  let res, body;
  try {
    res = await fetch(url, { headers, cache: "no-store" });
    body = await res.json().catch(() => ({}));
  } catch (e) {
    console.error(`call ${call}: request failed (${e.message}); retrying in 10 s`);
    await new Promise((r) => setTimeout(r, 10_000));
    continue;
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (body.skipped === "locked") {
    console.log(`call ${call}: another refresh is running; waiting 20 s`);
    await new Promise((r) => setTimeout(r, 20_000));
    continue;
  }
  if (!res.ok) {
    console.error(`call ${call}: HTTP ${res.status}`, body);
    if (res.status === 401 || res.status === 503) process.exit(1);
    if (++stalls >= 5) process.exit(1);
    await new Promise((r) => setTimeout(r, 10_000));
    continue;
  }
  const { checkpointBlock, head, blocksBehind, entries, scan, save } = body;
  console.log(
    `call ${call} (${secs} s): checkpoint ${checkpointBlock} / head ${head} (${blocksBehind} behind) · ` +
      `${entries} entries · +${scan?.chunks ?? 0} chunks, +${scan?.added ?? 0} added, stopped by ${scan?.stoppedBy} · save ${save}`,
  );
  if (scan?.caughtUp) {
    console.log("caught up: the ledger is complete to the chain head. The hourly cron keeps it current.");
    process.exit(0);
  }
  stalls = scan?.chunks ? 0 : stalls + 1;
  if (stalls >= 5) {
    console.error("no progress in 5 calls (RPC or price reads failing); stopping. Rerun later: nothing is lost.");
    process.exit(1);
  }
}
console.log(`stopped after ${maxCalls} calls; rerun to continue.`);
