/**
 * READ-ONLY report on one referrer's referrals and payout status.
 *
 * Redis: only HGETALL / HGET / HMGET / GET are ever sent (see `ro` below; anything else throws before
 * it reaches the server). It does NOT go through getVerifications (that writes verif:* cache keys) or
 * loadState/refresh (those can write stats:v1:*). Verification is read straight from the GoodDollar
 * Identity contract on chain.
 *
 * For each of the referrer's referrals: when it was recorded, GoodDollar verification now (and when it must be
 * renewed), whether it played, its progress under the current rules, whether it counts under the old rules
 * (played + verified) and the current ones, whether a request already holds it, and whether the 0xbfad…
 * wallet (the 3 Dec 2026 referral audit's funder) ever sent it CELO (Blockscout, read only).
 *
 *   cd frontend
 *   REDIS_URL='<production redis url>' npx vite-node scripts/referrer-report.ts 0x<referrer> [--skip-funder-check]
 *
 * Output: a table on screen and referrals-<address>.csv in OUT (default ~/blockslide-backups/referrer-report).
 * REDIS_URL is never printed.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createClient } from "redis";
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { celo } from "viem/chains";
import {
  CLAIMED_KEY, MAX_PAID_REFERRALS, MIN_PAYOUT_REFERRALS, PAYOUTS_KEY, REFERRALS_KEY, REFERRAL_REWARD_G,
  RULES_V2_LIVE_AT, parsePayout, parseRecords, referralProgress, requestLimit, startedAGame, type PayoutRequest,
} from "../src/lib/referrals";
import { blockToUnix, unixToBlock, REFERRALS_START_BLOCK } from "../src/lib/stats/config";
import { IDENTITY_ADDRESS } from "../src/lib/constants";

const OUT = process.env.OUT || join(homedir(), "blockslide-backups", "referrer-report");
const ME = (process.argv.find((a) => /^0x[0-9a-fA-F]{40}$/.test(a)) ?? "").toLowerCase();
if (!ME) throw new Error("usage: vite-node referrer-report.ts 0x<referrer>");
const url = process.env.REDIS_URL;
if (!url) throw new Error("REDIS_URL is not set");

/** When rules version 2 went live (PR #103's Production deployment). */
const RULES_V2_LIVE = RULES_V2_LIVE_AT;
const IDENTITY = IDENTITY_ADDRESS as Address;
/** IdentityV4 re-verification schedule, read on chain: reverifyDaysOptions[authCount] (was [30, 180] on 12 Dec 2026). */
let REVERIFY_DAYS: number[] = [];
const SYBIL_FUNDER = "0xbfadb002d192933cdfa62f4ce7ef86062ddea0e2";
const BLOCKSCOUT = process.env.BLOCKSCOUT_API_URL || "https://celo.blockscout.com/api/v2";

/** Every wallet SYBIL_FUNDER ever sent CELO to, with the time of the latest such transfer (Blockscout, read only). */
async function fundedBySybilFunder(): Promise<Record<string, string> | null> {
  const out: Record<string, string> = {};
  let params: Record<string, string> | null = null;
  for (let page = 0; page < 500; page++) {
    const q: string = params ? "?" + new URLSearchParams(params).toString() : "";
    const res = await fetch(`${BLOCKSCOUT}/addresses/${SYBIL_FUNDER}/transactions${q}`).catch(() => null);
    if (!res?.ok) return null;
    const body = (await res.json()) as { items: Array<{ from: { hash: string }; to: { hash: string } | null; value: string; timestamp: string }>; next_page_params: Record<string, string> | null };
    for (const t of body.items) {
      if (t.from.hash.toLowerCase() === SYBIL_FUNDER && t.to && BigInt(t.value) > 0n) out[t.to.hash.toLowerCase()] ??= t.timestamp.slice(0, 16);
    }
    params = body.next_page_params;
    if (!params) return out;
  }
  return null;
}

// ── Redis, read only ──────────────────────────────────────────────────────────
const ALLOWED = new Set(["HGETALL", "HGET", "HMGET", "GET"]);
const client = createClient({ url, socket: { connectTimeout: 10_000, reconnectStrategy: false } });
client.on("error", () => {}); // reported where it matters, without echoing the URL
async function ro(cmd: string, ...args: string[]): Promise<unknown> {
  if (!ALLOWED.has(cmd)) throw new Error(`refusing non-read command ${cmd}`);
  return client.sendCommand([cmd, ...args]);
}
const asHash = (r: unknown): Record<string, string> => {
  if (Array.isArray(r)) { const o: Record<string, string> = {}; for (let i = 0; i < r.length; i += 2) o[String(r[i])] = String(r[i + 1]); return o; }
  if (r instanceof Map) return Object.fromEntries([...r].map(([k, v]) => [String(k), String(v)]));
  return (r ?? {}) as Record<string, string>;
};

// ── Chain, read only ──────────────────────────────────────────────────────────
const chain = createPublicClient({ chain: celo, transport: http("https://forno.celo.org", { retryCount: 3, timeout: 15_000 }) });
const idAbi = parseAbi(["function isWhitelisted(address) view returns (bool)", "function identities(address) view returns (uint256 dateAuthenticated, uint256 dateAdded, string did, uint256 whitelistedOnChainId, uint8 status, uint32 authCount)", "function reverifyDaysOptions(uint256) view returns (uint32)"]);
async function identity(addrs: string[]) {
  const out: Record<string, { verified: boolean | null; lastAuth: number | null; added: number | null; authCount: number | null }> = {};
  if (!REVERIFY_DAYS.length) for (let k = 0n; k < 8n; k++) {
    try { REVERIFY_DAYS.push(Number(await chain.readContract({ address: IDENTITY, abi: idAbi, functionName: "reverifyDaysOptions", args: [k] }))); } catch { break; }
  }
  for (let i = 0; i < addrs.length; i += 100) {
    const group = addrs.slice(i, i + 100);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await chain.multicall({
          allowFailure: true,
          contracts: group.flatMap((a) => [
            { address: IDENTITY, abi: idAbi, functionName: "isWhitelisted" as const, args: [a as Address] as const },
            { address: IDENTITY, abi: idAbi, functionName: "identities" as const, args: [a as Address] as const },
          ]),
        });
        group.forEach((a, j) => {
          const w = res[2 * j], l = res[2 * j + 1];
          out[a] = {
            verified: w.status === "success" ? (w.result as boolean) : null,
            lastAuth: l.status === "success" && (l.result as readonly unknown[])[0] ? Number((l.result as readonly bigint[])[0]) : null,
            added: l.status === "success" && (l.result as readonly unknown[])[1] ? Number((l.result as readonly bigint[])[1]) : null,
            authCount: l.status === "success" ? Number((l.result as readonly unknown[])[5]) : null,
          };
        });
        break;
      } catch (e) { if (attempt === 2) group.forEach((a) => { out[a] ??= { verified: null, lastAuth: null, added: null, authCount: null }; }); }
    }
  }
  return out;
}

/** When this wallet must re-verify: dateAuthenticated + reverifyDaysOptions[authCount] days (IdentityV4.shouldReverify). */
const expiry = (id: { lastAuth: number | null; authCount: number | null }) =>
  id.lastAuth && id.authCount !== null && REVERIFY_DAYS[id.authCount] !== undefined ? (id.lastAuth + REVERIFY_DAYS[id.authCount] * 86_400) * 1000 : null;
const iso = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") + "Z" : "");
const yn = (v: boolean | null | undefined) => (v === true ? "Y" : v === false ? "N" : "?");

async function main() {
  await client.connect();
  const now = Date.now();

  const records = parseRecords(asHash(await ro("HGETALL", REFERRALS_KEY)));
  const mine = Object.entries(records).filter(([, r]) => r.referrer === ME).sort(([, a], [, b]) => a.at - b.at);
  const invitees = mine.map(([i]) => i);

  const rawState = (await ro("GET", "stats:v1:state")) as string | null;
  const state = rawState ? JSON.parse(rawState) : null;
  const addrs = state?.addrs ?? null;
  const log = state?.sessions ?? null;

  const requests = Object.values(asHash(await ro("HGETALL", PAYOUTS_KEY))).map(parsePayout).filter((r): r is PayoutRequest => !!r);
  const claimed = asHash(await ro("HGETALL", CLAIMED_KEY));
  const ledgerRefs = Object.values(asHash(await ro("HGETALL", "ledger:v1:referrals")))
    .map((s) => { try { return JSON.parse(s); } catch { return null; } })
    .filter((e) => e && (e.player === ME || e.to === ME));
  const names = invitees.length ? ((await ro("HMGET", "players:registry", ...invitees)) as (string | null)[]) : [];
  const meReg = (await ro("HGET", "players:registry", ME)) as string | null;
  await client.quit();

  const ids = await identity([ME, ...invitees]);
  const funded = process.argv.includes("--skip-funder-check") ? null : await fundedBySybilFunder();
  const bfad: Record<string, string> = funded ?? {};

  const rows = mine.map(([invitee, rec], k) => {
    const id = ids[invitee] ?? { verified: null, lastAuth: null, added: null, authCount: null };
    const cutoffBlock = unixToBlock(RULES_V2_LIVE / 1000);
    const activeBefore = addrs?.[invitee] ? addrs[invitee][0] < cutoffBlock : addrs ? false : null;
    const verifiedBefore = id.added === null ? (id.verified === false ? false : null) : id.added * 1000 < RULES_V2_LIVE;
    const played = addrs ? startedAGame(addrs[invitee]) : null;
    const p = referralProgress(invitee, rec.at, log, now);
    const isClaimed = claimed[invitee] ? (requests.find((r) => r.id === claimed[invitee])?.status ?? "claimed") : "";
    const v1 = played === null || id.verified === null ? null : played && id.verified;
    const v2 = p.qualified === null || id.verified === null ? (id.verified === false ? false : null) : p.qualified && id.verified;
    const expires = expiry(id);
    const why: string[] = [];
    if (id.verified === false) why.push(expires && expires < now ? `verification lapsed ${iso(expires)}` : "not GoodDollar-verified");
    if (played === false) why.push("never started a game");
    if (p.qualified === false && now < p.countsFrom) why.push("48 h wait not over");
    else if (p.qualified === false) why.push(`v2: ${p.games} game(s) on ${p.days} day(s) since ${iso(p.countsFrom)} (needs 3 on 2)`);
    if (p.qualified === null) why.push("v2: game history not loaded back to the cutoff (session log)");
    if (isClaimed) why.push(`already in a ${isClaimed} request`);
    if (bfad[invitee]) why.push(`funded by the 0xbfad… cluster (last CELO ${bfad[invitee]})`);
    let reg: string | null = null; try { reg = names[k] ? JSON.parse(names[k] as string).username ?? null : null; } catch { /* */ }
    return {
      referee: invitee, username: reg ?? "", referredAt: iso(rec.at), beforeCutoff: rec.at < RULES_V2_LIVE ? "Y" : "N",
      verified: yn(id.verified), firstWhitelisted: iso(id.added ? id.added * 1000 : null), lastAuth: iso(id.lastAuth ? id.lastAuth * 1000 : null), reverifyBy: iso(expires), played: yn(played),
      verifiedBeforeCutoff: yn(verifiedBefore), activeBeforeCutoff: yn(activeBefore),
      v2games: p.games, v2days: p.days, v2qualified: yn(p.qualified), oldRules: yn(v1), newRules: yn(v2),
      claimed: isClaimed, sybil: funded ? (bfad[invitee] ? "Y" : "N") : "?", reason: why.join("; ") || "counts",
    };
  });

  const csv = [Object.keys(rows[0] ?? { referee: 1 }).join(","), ...rows.map((r) => Object.values(r).map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))].join("\n");
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, `referrals-${ME}.csv`);
  writeFileSync(file, csv + "\n");

  const verifiedRows = rows.filter((r) => r.verified === "Y");
  console.log(`\nReferrer ${ME}  registry: ${meReg ? "yes" : "NO"}  verified: ${yn(ids[ME]?.verified)}  lastAuthenticated: ${iso((ids[ME]?.lastAuth ?? 0) * 1000)}  re-verify by: ${iso(ids[ME] ? expiry(ids[ME]) : null)}  (schedule ${JSON.stringify(REVERIFY_DAYS)} days by authCount)`);
  console.log(`Session log: coveredFrom ${log?.coveredFrom ?? "none"} (${log ? iso(blockToUnix(log.coveredFrom) * 1000) : "-"}), backfill target ${REFERRALS_START_BLOCK}, done: ${log ? log.coveredFrom <= REFERRALS_START_BLOCK : false}; stats checkpoint ${state?.checkpointBlock ?? "-"}`);
  const count = (f: (r: typeof rows[number]) => boolean) => rows.filter(f).length;
  console.log(`Joined ${rows.length} | played ${count((r) => r.played === "Y")} | verified ${verifiedRows.length} | before v2 cutoff ${count((r) => r.beforeCutoff === "Y")}`);
  console.log(`Count under OLD rules (played+verified, unclaimed): ${count((r) => r.oldRules === "Y" && !r.claimed)} | under NEW rules: ${count((r) => r.newRules === "Y" && !r.claimed)} (unknown: ${count((r) => r.newRules === "?" && !r.claimed)})`);
  // Owed under the old rules: referrals recorded before rules v2 went live that pass them (later ones are v2 only).
  const v1n = count((r) => r.beforeCutoff === "Y" && r.oldRules === "Y" && !r.claimed);
  const limit = requestLimit(ME, requests, now);
  console.log(`Owed under old rules (referred before ${iso(RULES_V2_LIVE)} only): ${v1n} x ${REFERRAL_REWARD_G} = ${(v1n * REFERRAL_REWARD_G).toLocaleString("en-US")} G$; one request may hold ${MAX_PAID_REFERRALS} (min ${MIN_PAYOUT_REFERRALS}); requestLimit now: ${JSON.stringify(limit)}`);
  console.log(`His payout requests: ${JSON.stringify(requests.filter((r) => r.inviter === ME).map((r) => ({ id: r.id, status: r.status, count: r.count, amountG: r.amountG, createdAt: iso(r.createdAt), rules: r.rules ?? 1, payTo: r.payTo })))}`);
  console.log(`Ledger referral entries for him: ${ledgerRefs.length}${ledgerRefs.length ? " " + JSON.stringify(ledgerRefs) : ""}`);
  console.log(`Stricter grandfathering (referred, first active AND first whitelisted before the cutoff, verified now, unclaimed): ${count((r) => r.beforeCutoff === "Y" && r.activeBeforeCutoff === "Y" && r.verifiedBeforeCutoff === "Y" && r.verified === "Y" && r.played === "Y" && !r.claimed)}`);
  console.log(`Referees funded by the 0xbfad… cluster: ${funded ? count((r) => r.sybil === "Y") : "not checked"}`);
  console.log(`\nVerified referees (${verifiedRows.length}):`);
  console.table(verifiedRows.map(({ referee, username, referredAt, verified, firstWhitelisted, played, v2games, v2days, oldRules, newRules, reason }) =>
    ({ referee, username, referredAt, verified, firstWhitelisted, played, "v2 games/days": `${v2games}/${v2days}`, old: oldRules, new: newRules, reason })));
  console.log(`\nAll ${rows.length} referrals written to ${file}`);
}

main().catch(async (e) => {
  console.error("failed:", e instanceof Error ? e.message.split(url).join("<REDIS_URL>") : e);
  try { await client.quit(); } catch { /* */ }
  process.exit(1);
});
