/**
 * Builds a list badge's wallet list FOR REVIEW (docs/runbooks/BADGES_GO_LIVE_RUNBOOK.md, step 4/5). Read-only:
 * it reads the subgraph, Celo and the live site, writes a list file, and signs or sends nothing. The Safe sets
 * a root only after the team has reviewed the printed list; scripts/badges/race-root.ts and ubi-root.ts turn
 * the reviewed file into the root and proofs.
 *
 *   cd frontend
 *   LIST_KIND=race RACE=4 SUBGRAPH_URL=<the app's subgraph URL> npx vite-node scripts/badge-lists.ts
 *   LIST_KIND=ubi npx vite-node scripts/badge-lists.ts
 *
 * race  The race's final standings, ranked exactly as /api/bounties ranks them (subgraph XP at the race's start
 *       and end blocks), then src/lib/badgeLists.raceBadgeList: the first 10 that are GoodDollar-verified AT THE
 *       RACE'S FINAL BLOCK (isWhitelisted read at that block on RPC and on CHECK_RPC; a wallet the two disagree
 *       on, or either can't read, stops the list) and not team wallets. Refused unless the race has ended and,
 *       for a race with rules, the team has confirmed its winners (config/bounties confirmedWinners). The
 *       standings are cross-checked against the live site's published winners (XP and leaderboard place); any
 *       difference stops the script. The list's first places are compared with confirmedWinners (the paid
 *       winners) and the result is printed and written to the file; a difference doesn't stop the script,
 *       because the badge rule (XP among verified players) can differ from a race's prize rules.
 * ubi   Every UbiContribution since the UBI upgrade block, read from the RPC (in chunks, each read twice and
 *       merged) and from Blockscout, merged; minus team wallets.
 *
 * Optional: RPC (default https://forno.celo.org), CHECK_RPC (second RPC for the race's verification reads,
 * default https://rpc.ankr.com/celo; both must serve historical state), EXCLUDE (comma-separated extra wallets to leave out),
 * OUT (default ../release/badges), SITE (default https://blockslide.app), SKIP_SITE_CHECK=1 (race only, when
 * the site can't be read; say so in the review), CHUNK (eth_getLogs range, default 5000).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, getAddress, http, parseAbi, parseAbiItem, toEventSelector, type PublicClient } from "viem";
import { celo } from "viem/chains";
import { bounties, getBountyStatus, type Bounty } from "../src/config/bounties";
import { RACE_BADGE_SIZE, UBI_CONTRIBUTIONS_FROM_BLOCK } from "../src/config/badges";
import { PRIZE_WALLET } from "../src/config/prizePayouts";
import { GAME2048_ADDRESS, IDENTITY_ADDRESS } from "../src/lib/constants";
import { firstBlockAtOrAfter, resolveBlockByTime } from "../src/lib/blockResolver";
import { goodDollarVerification } from "../src/lib/bountyEligibilityChain";
import { rankStandings, type PlayerSnapshot, type StandingRow } from "../src/lib/bountyStandings";
import { agreedReads, paidWinnersCheck, raceBadgeList, teamWallets, ubiContributorList, type UbiContributionLog } from "../src/lib/badgeLists";

const KIND = process.env.LIST_KIND ?? "";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const OUT = process.env.OUT ?? "../release/badges";
const SITE = (process.env.SITE ?? "https://blockslide.app").replace(/\/$/, "");
const EXTRA = (process.env.EXCLUDE ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const CHECK_RPC = process.env.CHECK_RPC ?? "https://rpc.ankr.com/celo";
const client = createPublicClient({ chain: celo, transport: http(RPC, { timeout: 30_000, retryCount: 3 }) }) as PublicClient;
const checkClient = createPublicClient({ chain: celo, transport: http(CHECK_RPC, { timeout: 30_000, retryCount: 3 }) }) as PublicClient;
const IDENTITY_ABI = parseAbi(["function isWhitelisted(address account) view returns (bool)"]);

function write(name: string, data: unknown) {
  mkdirSync(OUT, { recursive: true });
  const path = join(OUT, name);
  writeFileSync(path, `${JSON.stringify(data, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);
  return path;
}

async function team() {
  const owners = await client.readContract({
    address: getAddress(PRIZE_WALLET), abi: parseAbi(["function getOwners() view returns (address[])"]), functionName: "getOwners",
  });
  return { set: teamWallets(owners, EXTRA), owners };
}

// ── Race ──────────────────────────────────────────────────────────────────────

/** Players at a block, as /api/bounties reads them (app/api/bounties/route.ts playersAt). */
async function playersAt(url: string, block: bigint, filter: "verified" | "withXp"): Promise<Map<string, PlayerSnapshot>> {
  const out = new Map<string, PlayerSnapshot>();
  const where = filter === "verified" ? "isVerified: true" : `xp_gt: "0"`;
  let lastId = "0x";
  for (;;) {
    const query = `{ players(first: 1000, orderBy: id, where: { ${where}, id_gt: "${lastId}" }, block: { number: ${block} }) { id xp username firstSeen } }`;
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`subgraph ${res.status}`);
    const json = (await res.json()) as { data?: { players?: Array<{ id: string; xp: string; username: string | null; firstSeen: string }> }; errors?: unknown };
    if (json.errors || !json.data?.players) throw new Error(`subgraph returned errors: ${JSON.stringify(json.errors).slice(0, 300)}`);
    for (const p of json.data.players) out.set(p.id.toLowerCase(), { id: p.id.toLowerCase(), xp: BigInt(p.xp), username: p.username, firstSeen: Number(p.firstSeen) || 0 });
    if (json.data.players.length < 1000) return out;
    lastId = json.data.players[json.data.players.length - 1].id;
  }
}

/** The blocks /api/bounties uses (route.ts startSnapshotBlock / endSnapshotBlock). */
async function snapshotBlocks(b: Bounty) {
  if (b.exactWindow) {
    return { start: (await firstBlockAtOrAfter(client, new Date(b.startTime))) - 1n, end: (await firstBlockAtOrAfter(client, new Date(b.endTime))) - 1n };
  }
  return { start: await resolveBlockByTime(client, new Date(b.startTime)), end: await resolveBlockByTime(client, new Date(b.endTime)) };
}

/**
 * GoodDollar verification of each wallet at `block` (isWhitelisted, evaluated with that block's state and
 * timestamp, so an expired verification reads false). Read on RPC and on CHECK_RPC; a wallet is true or false
 * only when both answered the same, and null (unknown, which stops the list) otherwise.
 */
async function verifiedAtBlock(wallets: readonly string[], block: bigint): Promise<Map<string, boolean | null>> {
  const read = async (c: PublicClient): Promise<(boolean | null)[]> => {
    try {
      const res = await c.multicall({
        allowFailure: true, blockNumber: block,
        contracts: wallets.map((w) => ({ address: IDENTITY_ADDRESS, abi: IDENTITY_ABI, functionName: "isWhitelisted" as const, args: [w as `0x${string}`] })),
      });
      return res.map((r) => (r.status === "success" ? (r.result as boolean) : null));
    } catch {
      return wallets.map(() => null);
    }
  };
  const [a, b] = await Promise.all([read(client), read(checkClient)]);
  return agreedReads(wallets, a, b);
}

/** The live site's published winners must sit at the same place with the same XP in these standings. */
async function siteCheck(b: Bounty, rows: StandingRow[]): Promise<string> {
  if (process.env.SKIP_SITE_CHECK === "1") return "skipped (SKIP_SITE_CHECK=1)";
  const res = await fetch(`${SITE}/api/bounties`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${SITE}/api/bounties answered ${res.status}; rerun later or set SKIP_SITE_CHECK=1`);
  const body = (await res.json()) as { bounties: Array<{ id: string; standings: { phase: string; winners?: Array<{ rank: number; displayName: string | null; xp: string; leaderboardRank?: number }> } }> };
  const pub = body.bounties.find((x) => x.id === b.id);
  if (!pub || pub.standings.phase !== "final" || !pub.standings.winners?.length) throw new Error(`${SITE} shows no final winners for ${b.id}`);
  const problems: string[] = [];
  pub.standings.winners.forEach((w, i) => {
    const place = w.leaderboardRank ?? i + 1;
    const row = rows[place - 1];
    if (!row) problems.push(`winner ${w.rank} (${w.displayName}) is at leaderboard place ${place}, past the end of these standings`);
    else if (row.bountyXp.toString() !== w.xp) problems.push(`place ${place}: site XP ${w.xp}, here ${row.bountyXp}`);
    else if (w.displayName && (row.username?.trim() || null) !== w.displayName) problems.push(`place ${place}: site name ${w.displayName}, here ${row.username}`);
  });
  if (problems.length) throw new Error(`These standings don't match ${SITE}'s published result:\n  ${problems.join("\n  ")}`);
  return `${pub.standings.winners.length} published winners match (place and XP)`;
}

async function raceList() {
  const raceId = Number(process.env.RACE);
  const b = bounties[raceId - 1];
  if (!Number.isInteger(raceId) || !b || b.id !== `bounty-${raceId}`) throw new Error(`RACE must be a bounty number 1–${bounties.length} (bounty-N in config/bounties.ts)`);
  if (getBountyStatus(b) !== "ended") throw new Error(`${b.id} hasn't ended: its standings aren't final`);
  if (b.rules && !b.confirmedWinners?.length) throw new Error(`${b.id} has rules and no confirmedWinners: its final standings aren't confirmed yet`);
  const url = process.env.SUBGRAPH_URL ?? process.env.NEXT_PUBLIC_SUBGRAPH_URL;
  if (!url) throw new Error("Set SUBGRAPH_URL to the subgraph the app reads (the NEXT_PUBLIC_SUBGRAPH_URL value)");

  const blocks = await snapshotBlocks(b);
  const filter = b.rules ? "withXp" : "verified";
  const [start, end] = await Promise.all([playersAt(url, blocks.start, filter), playersAt(url, blocks.end, filter)]);
  const rows = rankStandings(start, end);
  const site = await siteCheck(b, rows);

  const { set: teamSet, owners } = await team();
  // Verification is read at the race's final block, in rank order, 100 at a time, until the list is full.
  const verifiedBlock = blocks.end;
  const verified = new Map<string, boolean | null>();
  let result = raceBadgeList(rows, verified, teamSet, RACE_BADGE_SIZE);
  for (let i = 0; !(result.complete && (result.listed.length === RACE_BADGE_SIZE || i >= rows.length)); i += 100) {
    if (i >= rows.length) break;
    const batch = rows.slice(i, i + 100).map((r) => r.id).filter((id) => !teamSet.has(id));
    for (const [k, v] of await verifiedAtBlock(batch, verifiedBlock)) verified.set(k, v);
    result = raceBadgeList(rows, verified, teamSet, RACE_BADGE_SIZE);
    if (!result.complete && result.unreadAt && verified.has(result.unreadAt.wallet.toLowerCase())) break; // read, but failed
  }

  // For the reviewer only: who is verified today (it doesn't change the list).
  const nowVerified = await goodDollarVerification(client, [...result.listed, ...result.skipped].map((r) => r.wallet.toLowerCase()));
  const now = (w: string) => ({ true: "verified now", false: "not verified now", null: "now unknown" })[String(nowVerified.get(w.toLowerCase()) ?? null) as "true" | "false" | "null"];
  const paid = paidWinnersCheck(b.confirmedWinners ?? [], result.listed);

  console.log(`\n${b.title} (${b.id} → race ${raceId}, badge ${1000 + raceId})`);
  console.log(`Standings: subgraph XP at blocks ${blocks.start} → ${blocks.end}, ${rows.length} players. Site check: ${site}`);
  console.log(`Verification: isWhitelisted at the race's final block ${verifiedBlock}, read on ${RPC} and ${CHECK_RPC} (they must agree)`);
  console.log(`Team wallets left out: ${teamSet.size} (owners, prize Safe, funding wallet, Safe signers ${owners.join(", ")}${EXTRA.length ? `, EXCLUDE ${EXTRA.join(", ")}` : ""})\n`);
  for (const r of result.listed) console.log(`  LIST  #${String(r.rank).padStart(3)}  ${r.wallet}  ${String(r.raceXp).padStart(10)} XP  ${r.username ?? "(no name)"}  (${now(r.wallet)})`);
  for (const r of result.skipped) console.log(`  skip  #${String(r.rank).padStart(3)}  ${r.wallet}  ${String(r.raceXp).padStart(10)} XP  ${r.username ?? "(no name)"}  — ${r.reason}${r.reason === "team wallet" ? "" : ` at block ${verifiedBlock} (${now(r.wallet)})`}`);
  if (!result.complete) {
    console.error(`\nSTOP: GoodDollar verification at block ${verifiedBlock} couldn't be read (or the two RPCs disagreed) for #${result.unreadAt?.rank} ${result.unreadAt?.wallet}. Nothing written; rerun.`);
    process.exit(1);
  }
  console.log(`\nPaid winners (confirmedWinners) vs the list's first ${paid.winners} places: ${paid.match ? "MATCH" : "DIFFERENT"}`);
  for (const p of paid.places) console.log(`  place ${p.place}: paid ${p.paidWinnerName} ${p.paidWinner} | list ${p.listedName ?? "(none)"} ${p.listed ?? ""}  ${p.match ? "same" : "DIFFERENT"}`);
  const path = write(`race-${raceId}-list.json`, {
    kind: "race", raceId, bountyId: b.id, title: b.title, builtAt: new Date().toISOString(),
    rule: "Top 10 by race XP among players GoodDollar-verified at the race's final block, excluding team wallets, from the race's final standings",
    standings: { startBlock: blocks.start, endBlock: blocks.end, players: rows.length, siteCheck: site },
    verification: { atBlock: verifiedBlock, rpcs: [RPC, CHECK_RPC] },
    paidWinnersCheck: paid,
    teamWallets: [...teamSet],
    wallets: result.listed.map((r) => r.wallet),
    listed: result.listed,
    skipped: result.skipped,
  });
  console.log(`\nWrote ${path}: ${result.listed.length} wallets. Review it; then scripts/badges/race-root.ts builds the root.`);
}

// ── UBI contributors ─────────────────────────────────────────────────────────

const UBI_EVENT = parseAbiItem("event UbiContribution(address indexed buyer, uint8 indexed item, uint256 itemId, uint256 quantity, uint256 amountPaid, uint256 contribution, address indexed recipient)");

async function rpcLogs(toBlock: bigint): Promise<UbiContributionLog[]> {
  const chunk = BigInt(process.env.CHUNK ?? 5_000);
  const out: UbiContributionLog[] = [];
  for (let from = UBI_CONTRIBUTIONS_FROM_BLOCK; from <= toBlock; from += chunk) {
    const to = from + chunk - 1n > toBlock ? toBlock : from + chunk - 1n;
    // Each range read twice and merged: public Celo RPCs sometimes return an empty list for a range with logs.
    for (let pass = 0; pass < 2; pass++) {
      const logs = await client.getLogs({ address: GAME2048_ADDRESS, event: UBI_EVENT, fromBlock: from, toBlock: to });
      for (const l of logs) {
        if (l.removed || l.blockNumber === null || l.logIndex === null || l.transactionHash === null) continue;
        out.push({ buyer: l.args.buyer!, blockNumber: l.blockNumber, transactionHash: l.transactionHash, logIndex: l.logIndex, amountPaid: l.args.amountPaid!, contribution: l.args.contribution! });
      }
    }
  }
  return out;
}

async function blockscoutLogs(toBlock: bigint): Promise<UbiContributionLog[] | null> {
  const topic0 = toEventSelector(UBI_EVENT);
  const out: UbiContributionLog[] = [];
  let from = UBI_CONTRIBUTIONS_FROM_BLOCK;
  try {
    for (;;) {
      const u = `https://celo.blockscout.com/api?module=logs&action=getLogs&address=${GAME2048_ADDRESS}&topic0=${topic0}&fromBlock=${from}&toBlock=${toBlock}`;
      const j = (await (await fetch(u, { signal: AbortSignal.timeout(60_000) })).json()) as { result?: Array<{ topics: string[]; data: string; blockNumber: string; logIndex: string; transactionHash: string }> };
      const rs = Array.isArray(j.result) ? j.result : [];
      for (const r of rs) {
        const words = r.data.slice(2).match(/.{64}/g) ?? [];
        out.push({
          buyer: `0x${r.topics[1].slice(26)}`, blockNumber: BigInt(r.blockNumber), transactionHash: r.transactionHash,
          logIndex: r.logIndex === "0x" ? 0 : Number(BigInt(r.logIndex)), amountPaid: BigInt(`0x${words[2]}`), contribution: BigInt(`0x${words[3]}`),
        });
      }
      if (rs.length < 1000) return out;
      from = BigInt(rs[rs.length - 1].blockNumber) + 1n;
    }
  } catch (e) {
    console.error(`Blockscout couldn't be read (${(e as Error).message}); using the RPC alone.`);
    return null;
  }
}

async function ubiList() {
  const toBlock = await client.getBlockNumber();
  const [fromRpc, fromBlockscout] = await Promise.all([rpcLogs(toBlock), blockscoutLogs(toBlock)]);
  const { set: teamSet } = await team();
  const result = ubiContributorList([...fromRpc, ...(fromBlockscout ?? [])], teamSet);
  const key = (l: UbiContributionLog) => `${l.transactionHash.toLowerCase()}:${l.logIndex}`;
  const rpcKeys = new Set(fromRpc.map(key));
  const onlyBlockscout = (fromBlockscout ?? []).filter((l) => !rpcKeys.has(key(l))).length;

  console.log(`\nFirst UBI contribution: UbiContribution events from block ${UBI_CONTRIBUTIONS_FROM_BLOCK} to ${toBlock}`);
  console.log(`Sources: RPC ${new Set(fromRpc.map(key)).size} logs, Blockscout ${fromBlockscout ? new Set(fromBlockscout.map(key)).size : "unavailable"}, merged ${result.logs}${onlyBlockscout ? ` (${onlyBlockscout} only in Blockscout: the RPC missed some)` : ""}\n`);
  for (const r of result.listed) console.log(`  LIST  ${r.wallet}  ${r.purchases} purchase(s), ${Number(BigInt(r.contributed)) / 1e18} G$ to UBI, first in block ${r.firstBlock}`);
  for (const r of result.skipped) console.log(`  skip  ${r.wallet}  ${r.purchases} purchase(s), ${Number(BigInt(r.contributed)) / 1e18} G$ to UBI — ${r.reason}`);
  const path = write("ubi-contributors-list.json", {
    kind: "ubi", builtAt: new Date().toISOString(), fromBlock: UBI_CONTRIBUTIONS_FROM_BLOCK, toBlock,
    rule: "Every wallet with a UbiContribution event since the UBI upgrade, excluding team wallets",
    sources: { rpc: new Set(fromRpc.map(key)).size, blockscout: fromBlockscout ? new Set(fromBlockscout.map(key)).size : null, merged: result.logs },
    teamWallets: [...teamSet],
    wallets: result.listed.map((r) => r.wallet),
    listed: result.listed,
    skipped: result.skipped,
  });
  console.log(`\nWrote ${path}: ${result.listed.length} wallets. Review it; then scripts/badges/ubi-root.ts builds the root.`);
  if (result.listed.length === 0) console.log("The list is empty: there is nothing for the Safe to set yet.");
}

if (KIND === "race") await raceList();
else if (KIND === "ubi") await ubiList();
else throw new Error("Set LIST_KIND to race or ubi");
