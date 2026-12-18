import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, parseAbiItem, type PublicClient } from "viem";
import { celo } from "viem/chains";
import { GAME2048_ADDRESS } from "../../../../src/lib/constants";
import { boundaryBlock, redisBoundaryStore } from "../../../../src/lib/boundaryBlock";
import { getHeadBlock } from "../../../../src/lib/stats/scan";
import {
  aggregateToday, dedupeLogs, nextResetMs, rankOf, utcDayStartMs,
  type TodayEntry, type TodayLog, type TodayResponse,
} from "../../../../src/lib/leaderboardToday";

/**
 * Today's leaderboard (UTC day, which resets at 1:00 AM in Lagos). Reads XpEarned and ScoreSubmitted logs
 * from the day's first block to the chain head, in 5,000-block chunks. Each chunk is read twice and merged,
 * because public RPCs sometimes return an empty list for a range that has logs; a missed log can only
 * undercount. A scan that runs out of time says complete: false. The result is cached for 60 seconds.
 */

const CHUNK = 5_000n;
const REPEATS = 2;
const PARALLEL = 6;
const TIME_BUDGET_MS = 25_000;
const CACHE_MS = 60_000;
const TOP = 100;

const XP_EVENT = parseAbiItem("event XpEarned(address indexed player, uint256 amount, uint256 total)");
const SCORE_EVENT = parseAbiItem("event ScoreSubmitted(address indexed player, uint256 score, uint32 highestTile)");
const CLAIM_EVENT = parseAbiItem("event DailyRewardsClaimed(address indexed player, uint256 count, uint256 amount)");

const SUBGRAPH_URL = process.env.NEXT_PUBLIC_SUBGRAPH_URL ?? process.env.SUBGRAPH_URL ?? "";

/** The full ranking is cached (not just the top list) so any player's own place can be read from it. */
let cache: { at: number; dayStart: string; ranked: TodayEntry[]; body: Omit<TodayResponse, "you"> } | null = null;

function client(): PublicClient {
  return createPublicClient({ chain: celo, transport: http("https://forno.celo.org") }) as PublicClient;
}

type RawLog = { blockNumber: bigint | null; logIndex: number | null; args: { player?: `0x${string}`; amount?: bigint; count?: bigint } };
const toLogs = (logs: readonly RawLog[], field: "amount" | "count" = "amount"): TodayLog[] => logs.map((l) => ({
  block: l.blockNumber ?? 0n,
  logIndex: l.logIndex ?? 0,
  player: String(l.args.player ?? "").toLowerCase(),
  amount: l.args[field] !== undefined ? BigInt(l.args[field] as bigint) : 0n,
}));

type Logs = { xp: TodayLog[]; score: TodayLog[]; claim: TodayLog[] };

async function readLogs(pc: PublicClient, from: bigint, to: bigint): Promise<Logs> {
  const [xpRaw, scoreRaw, claimRaw] = await Promise.all([
    pc.getLogs({ address: GAME2048_ADDRESS, event: XP_EVENT, fromBlock: from, toBlock: to }),
    pc.getLogs({ address: GAME2048_ADDRESS, event: SCORE_EVENT, fromBlock: from, toBlock: to }),
    pc.getLogs({ address: GAME2048_ADDRESS, event: CLAIM_EVENT, fromBlock: from, toBlock: to }),
  ]);
  return { xp: toLogs(xpRaw), score: toLogs(scoreRaw), claim: toLogs(claimRaw, "count") };
}

/** Reads one chunk REPEATS times and merges the results. */
async function readChunk(pc: PublicClient, from: bigint, to: bigint) {
  const reads = await Promise.all(Array.from({ length: REPEATS }, () => readLogs(pc, from, to)));
  return {
    xp: dedupeLogs(reads.flatMap((r) => r.xp)),
    score: dedupeLogs(reads.flatMap((r) => r.score)),
    claim: dedupeLogs(reads.flatMap((r) => r.claim)),
  };
}

async function firstSeenFor(addresses: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!SUBGRAPH_URL || addresses.length === 0) return out;
  try {
    const res = await fetch(SUBGRAPH_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `query($ids:[Bytes!]!){ players(first: 1000, where: { id_in: $ids }) { id firstSeen } }`,
        variables: { ids: addresses },
      }),
    });
    const json = (await res.json()) as { data?: { players?: { id: string; firstSeen: string | number }[] } };
    for (const p of json.data?.players ?? []) out.set(p.id.toLowerCase(), Number(p.firstSeen) || 0);
  } catch {
    // Without firstSeen the New badge is simply not shown.
  }
  return out;
}

async function build(now: number): Promise<{ ranked: TodayEntry[]; body: Omit<TodayResponse, "you"> }> {
  const pc = client();
  const dayStart = utcDayStartMs(now);
  const startedAt = Date.now();
  const [head, fromBlock] = await Promise.all([
    getHeadBlock(),
    boundaryBlock(pc, new Date(dayStart), { store: redisBoundaryStore }),
  ]);
  const toHead = BigInt(head);

  const xp: TodayLog[] = [];
  const score: TodayLog[] = [];
  const claim: TodayLog[] = [];
  let next = fromBlock;
  let complete = true;
  while (next <= toHead) {
    if (Date.now() - startedAt > TIME_BUDGET_MS) { complete = false; break; }
    const batch: [bigint, bigint][] = [];
    for (let i = 0; i < PARALLEL && next <= toHead; i++) {
      const to = next + CHUNK - 1n < toHead ? next + CHUNK - 1n : toHead;
      batch.push([next, to]);
      next = to + 1n;
    }
    const parts = await Promise.all(batch.map(([a, b]) => readChunk(pc, a, b)));
    for (const p of parts) { xp.push(...p.xp); score.push(...p.score); claim.push(...p.claim); }
  }

  const ranked = aggregateToday(xp, score, new Map(), claim);
  const top = ranked.slice(0, TOP);
  const seen = await firstSeenFor(top.map((e) => e.address));
  const entries = top.map((e) => ({ ...e, firstSeen: seen.get(e.address) ?? null }));

  return {
    ranked,
    body: {
      dayStart: new Date(dayStart).toISOString(),
      resetsAt: new Date(nextResetMs(now)).toISOString(),
      complete,
      headBlock: head,
      totalPlayers: ranked.length,
      entries,
      generatedAt: now,
    },
  };
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export async function GET(req: NextRequest) {
  const now = Date.now();
  const asked = req.nextUrl.searchParams.get("address");
  const who = asked && ADDRESS.test(asked) ? asked.toLowerCase() : null;
  const dayStart = new Date(utcDayStartMs(now)).toISOString();
  try {
    const cur = cache && now - cache.at < CACHE_MS && cache.dayStart === dayStart ? cache : null;
    const built = cur ?? (await build(now));
    // Only a complete read is worth caching for a minute; a partial read is retried on the next request.
    if (!cur && built.body.complete) cache = { at: now, dayStart, ranked: built.ranked, body: built.body };
    let you: TodayResponse["you"] = null;
    if (who) {
      const rank = rankOf(built.ranked, who);
      if (rank) {
        const e = built.ranked[rank - 1];
        const seen = await firstSeenFor([who]);
        you = { ...e, rank, firstSeen: seen.get(who) ?? null };
      }
    }
    return NextResponse.json({ ...built.body, you } satisfies TodayResponse);
  } catch (err) {
    console.error("[leaderboard/today] scan failed", err);
    return NextResponse.json({ error: "Today's leaderboard is unavailable right now" }, { status: 503 });
  }
}
