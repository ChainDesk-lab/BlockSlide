/**
 * Server side of bounty categories: reads the chain (bountyActivityChain), then builds the public lists
 * (bountyCategories). Shared by /api/bounties/activity and the admin export, so both see the same lists.
 */
import { createPublicClient, type PublicClient } from "viem";
import { celo } from "viem/chains";
import { bountyTransport } from "./bountyRpc";
import { bounties, getBountyStatus, isTeamWallet } from "../config/bounties";
import { getRedis } from "../../app/api/_lib/redis";
import { dayAt, dayStarts, summarize, type PlayerActivity } from "./bountyActivity";
import { boundaryBlocks, bountyActivity, usernamesOf } from "./bountyActivityChain";
import { buildCategories, upcomingCategories, type PublicCategories } from "./bountyCategories";
import { redisBoundaryStore } from "./boundaryBlock";
import { goodDollarVerification, type ScanStore } from "./bountyEligibilityChain";

// Every configured RPC, in order: a node that refuses a request (or a range) hands it to the next one.
// It used to be the first entry only, with no fallback, so one bad node stalled the whole scan.
let client: PublicClient | null = null;
export const bountyRpc = () => (client ??= createPublicClient({ chain: celo, transport: bountyTransport(process.env.CELO_RPC_URLS) }) as PublicClient);

const store: ScanStore = {
  async load(key) { const r = await getRedis(); return r ? await r.get(key) : null; },
  async save(key, value) { const r = await getRedis(); if (r) await r.set(key, value, { EX: 60 * 60 * 24 * 90 }); },
};

export interface CategoriesResult {
  categories: PublicCategories;
  /** Per-player activity (team included), for the admin export. Empty before the start. */
  players: Map<string, PlayerActivity>;
  /** The last block counted (the end block once ended, else the head when read). */
  toBlock: bigint | null;
  /** GoodDollar verification (at toBlock once ended) and usernames of the non-team players. */
  verified: Map<string, boolean | null>;
  names: Map<string, string | null>;
  status: "upcoming" | "live" | "ended";
  scanComplete: boolean;
}

export async function computeCategories(id: string, now = Date.now()): Promise<CategoriesResult | null> {
  const b = bounties.find((x) => x.id === id);
  if (!b?.categories) return null;
  const starts = dayStarts(b.startTime, b.endTime, b.dayHours ?? 24);
  let status = getBountyStatus(b, new Date(now));
  if (status === "upcoming") return empty(b.id, starts);

  const rpc = bountyRpc();
  // Day boundaries are resolved against the head block's time, not the server clock, so a boundary the
  // chain hasn't reached yet is "future" (null) and every block read (up to this head) is before it.
  const head = await rpc.getBlock();
  const boundaries = await boundaryBlocks(rpc, starts, Number(head.timestamp) * 1000, { pins: b.pinnedBlocks, store: redisBoundaryStore });
  const fromBlock = boundaries[0];
  if (fromBlock === null || head.number === null) return empty(b.id, starts);
  const endBoundary = boundaries[boundaries.length - 1];
  const toBlock = endBoundary !== null ? endBoundary - 1n : head.number;
  if (status === "ended" && endBoundary === null) status = "live"; // the chain is a few seconds behind the clock
  const scan = await bountyActivity(rpc, b.id, fromBlock, toBlock, store);
  const players = summarize(scan.entries, boundaries);
  const team = (p: string) => !!b.excludeTeam && isTeamWallet(p);
  const ids = [...players.keys()].filter((p) => !team(p));
  const atBlock = status === "ended" && b.verifiedAtEnd && endBoundary !== null ? toBlock : undefined;
  const [verified, names] = await Promise.all([goodDollarVerification(rpc, ids, atBlock), usernamesOf(rpc, ids)]);
  const days = starts.length - 1;
  const categories = buildCategories({
    id: b.id, status, categories: b.categories, dayStarts: starts,
    today: status === "ended" ? days : (dayAt(starts, now) ?? days),
    now, players, verified, names, isTeam: team, scanComplete: scan.complete,
  });
  return { categories, players, toBlock, verified, names, status, scanComplete: scan.complete };
}

const empty = (id: string, starts: number[]): CategoriesResult => ({
  categories: upcomingCategories(id, starts), players: new Map(), toBlock: null, verified: new Map(), names: new Map(), status: "upcoming", scanComplete: true,
});
