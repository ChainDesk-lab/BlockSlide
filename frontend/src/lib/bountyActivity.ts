/**
 * Bounty categories from on-chain events (pure; the chain reads are in bountyActivityChain.ts).
 *
 * One scan of the game contract's logs inside the bounty window gives three kinds of entry:
 * - "score": ScoreSubmitted(player, score, highestTile), one per finished game: a play day;
 * - "xp": XpEarned(player, amount, total), the XP one game added: daily XP;
 * - "purchase": one of the four Shop purchase events, with whether a price was paid.
 *
 * Bounty days run from the start in `dayHours` steps (noon to noon WAT for Bounty 5). A day is a range
 * of blocks: from the first block at or after its start to the last block before the next day's start,
 * so a game in a block stamped 11:59:59 WAT belongs to the earlier day and one stamped 12:00:00 to the
 * next. The window's last day ends at the exclusive end, so nothing at or after it counts.
 *
 * Nothing is rounded or guessed: an entry outside every day is ignored, and until the scan has read the
 * whole window the numbers are a lower bound (the caller says so on the page).
 */
import { toEventSelector, type Hex } from "viem";
import { PURCHASE_TOPICS } from "./bountyEligibility";

export const SCORE_SUBMITTED_TOPIC: Hex = toEventSelector("ScoreSubmitted(address,uint256,uint32)");
export const XP_EARNED_TOPIC: Hex = toEventSelector("XpEarned(address,uint256,uint256)");
export const ACTIVITY_TOPICS: Hex[] = [SCORE_SUBMITTED_TOPIC, XP_EARNED_TOPIC, ...PURCHASE_TOPICS];

const PURCHASE_SET = new Set(PURCHASE_TOPICS.map((t) => t.toLowerCase()));

export type ActivityKind = "score" | "xp" | "purchase";
export interface ActivityEntry {
  block: bigint;
  player: string; // lowercase
  kind: ActivityKind;
  /** XP for "xp"; price paid for "purchase" (0 = free); 0 for "score". */
  amount: bigint;
  /** Lowercase transaction hash (purchases count once per transaction). */
  tx: string;
}

export interface ActivityLog {
  address: string;
  topics: readonly string[];
  data: string;
  blockNumber: bigint | number | string;
  logIndex: number | string;
  transactionHash: string;
  removed?: boolean;
}

const big = (v: bigint | number | string) => (typeof v === "bigint" ? v : BigInt(v));
const num = (v: number | string) => (typeof v === "number" ? v : Number(BigInt(v)));
const word = (data: string, i: number): bigint => {
  const hex = data.startsWith("0x") ? data.slice(2) : data;
  const w = hex.slice(i * 64, i * 64 + 64);
  return w.length === 64 ? BigInt(`0x${w}`) : 0n;
};
const lastWord = (data: string): bigint => {
  const hex = data.startsWith("0x") ? data.slice(2) : data;
  return hex.length >= 64 ? BigInt(`0x${hex.slice(-64)}`) : 0n;
};

/**
 * Adds game logs to `seen` (key "block:logIndex"); returns how many were new. Ignored: other contracts,
 * other events, removed logs, logs outside [fromBlock, toBlock], and logs already seen (the scan reads
 * every range more than once).
 */
export function addActivityLogs(seen: Map<string, ActivityEntry>, logs: readonly ActivityLog[], game: string, fromBlock: bigint, toBlock: bigint): number {
  const gameLc = game.toLowerCase();
  let added = 0;
  for (const l of logs) {
    if (l.removed || l.address.toLowerCase() !== gameLc) continue;
    const t0 = l.topics[0]?.toLowerCase();
    const playerTopic = l.topics[1];
    if (!t0 || !playerTopic || playerTopic.length !== 66 || !l.transactionHash) continue;
    let kind: ActivityKind;
    let amount = 0n;
    if (t0 === SCORE_SUBMITTED_TOPIC) kind = "score";
    else if (t0 === XP_EARNED_TOPIC) { kind = "xp"; amount = word(l.data ?? "0x", 0); }
    else if (PURCHASE_SET.has(t0)) { kind = "purchase"; amount = lastWord(l.data ?? "0x"); }
    else continue;
    const block = big(l.blockNumber);
    if (block < fromBlock || block > toBlock) continue;
    const key = `${block}:${num(l.logIndex)}`;
    if (seen.has(key)) continue;
    seen.set(key, { block, player: `0x${playerTopic.slice(26)}`.toLowerCase(), kind, amount, tx: l.transactionHash.toLowerCase() });
    added++;
  }
  return added;
}

// ── Bounty days ───────────────────────────────────────────────────────────

/** The start time of each bounty day, plus the end (days + 1 instants, in ms). */
export function dayStarts(startIso: string, endIso: string, dayHours: number): number[] {
  const start = Date.parse(startIso), end = Date.parse(endIso), step = dayHours * 3_600_000;
  if (!(step > 0) || !(end > start)) throw new Error("bad bounty window");
  const out: number[] = [];
  for (let t = start; t < end; t += step) out.push(t);
  out.push(end);
  return out;
}

/** The bounty day (1-based) at `now`, or null outside the window. */
export function dayAt(starts: readonly number[], now: number): number | null {
  for (let i = 0; i < starts.length - 1; i++) if (now >= starts[i] && now < starts[i + 1]) return i + 1;
  return null;
}

/**
 * The bounty day (1-based) of a block, given the first block of each day boundary (`boundaryBlocks[i]` is the
 * first block at or after `starts[i]`; null for a boundary that hasn't happened yet). Null outside the window.
 */
export function dayOfBlock(block: bigint, boundaryBlocks: readonly (bigint | null)[]): number | null {
  const days = boundaryBlocks.length - 1;
  for (let d = 0; d < days; d++) {
    const from = boundaryBlocks[d];
    if (from === null || block < from) return null;
    const next = boundaryBlocks[d + 1];
    if (next === null || block < next) return d + 1;
  }
  return null;
}

// ── Per-player summaries ──────────────────────────────────────────────────

export interface PlayerActivity {
  id: string;
  /** Distinct transactions in which the player paid for at least one Shop item. */
  purchases: number;
  /** Bounty days (1-based) with at least one finished game. */
  playDays: number[];
  /** XP earned per bounty day (index 0 = day 1). */
  xpByDay: bigint[];
  /** First block with XP on each day (ties on the daily board go to the earlier player). */
  firstXpBlockByDay: (bigint | null)[];
}

export function summarize(entries: Iterable<ActivityEntry>, boundaryBlocks: readonly (bigint | null)[]): Map<string, PlayerActivity> {
  const days = boundaryBlocks.length - 1;
  const out = new Map<string, PlayerActivity>();
  const txs = new Map<string, Set<string>>();
  const playDays = new Map<string, Set<number>>();
  const get = (id: string) => {
    let p = out.get(id);
    if (!p) out.set(id, (p = { id, purchases: 0, playDays: [], xpByDay: Array(days).fill(0n), firstXpBlockByDay: Array(days).fill(null) }));
    return p;
  };
  for (const e of entries) {
    const d = dayOfBlock(e.block, boundaryBlocks);
    if (d === null) continue;
    const p = get(e.player);
    if (e.kind === "purchase") {
      if (e.amount === 0n) continue;
      let set = txs.get(e.player);
      if (!set) txs.set(e.player, (set = new Set()));
      set.add(e.tx);
    } else if (e.kind === "score") {
      let set = playDays.get(e.player);
      if (!set) playDays.set(e.player, (set = new Set()));
      set.add(d);
    } else {
      p.xpByDay[d - 1] += e.amount;
      const first = p.firstXpBlockByDay[d - 1];
      if (e.amount > 0n && (first === null || e.block < first)) p.firstXpBlockByDay[d - 1] = e.block;
    }
  }
  out.forEach((p, id) => {
    p.purchases = txs.get(id)?.size ?? 0;
    p.playDays = [...(playDays.get(id) ?? [])].sort((a, b) => a - b);
  });
  return out;
}

/** The longest run of consecutive days in `days` (sorted or not). */
export function longestRun(days: readonly number[]): number {
  const set = new Set(days);
  let best = 0;
  for (const d of set) {
    if (set.has(d - 1)) continue;
    let n = 1;
    while (set.has(d + n)) n++;
    if (n > best) best = n;
  }
  return best;
}

/**
 * The run still going on `today`: consecutive play days ending today, or ending yesterday when the player
 * hasn't played yet today (the run isn't broken until today ends). 0 if neither. After the bounty, pass the
 * last day: the run ending on it.
 */
export function currentRun(days: readonly number[], today: number): number {
  const set = new Set(days);
  let end = set.has(today) ? today : set.has(today - 1) ? today - 1 : null;
  if (end === null) return 0;
  let n = 0;
  while (set.has(end)) { n++; end--; }
  return n;
}

/** Equal share of a pool in dollars, to the cent (rounded down, so the shares never exceed the pool). */
export function equalShareUsd(poolUsd: number, qualifiers: number): number | null {
  if (qualifiers <= 0) return null;
  return Math.floor((poolUsd * 100) / qualifiers) / 100;
}

export interface DailyRow { rank: number; id: string; xp: bigint }

/**
 * Day `day`'s board: players with XP that day, most first; ties go to whoever earned XP first that day,
 * then the lower address. `include` filters (eligible players only).
 */
export function dailyBoard(players: Iterable<PlayerActivity>, day: number, include: (id: string) => boolean = () => true): DailyRow[] {
  const rows = [...players]
    .filter((p) => include(p.id) && (p.xpByDay[day - 1] ?? 0n) > 0n)
    .sort((a, b) => {
      const xa = a.xpByDay[day - 1], xb = b.xpByDay[day - 1];
      if (xa !== xb) return xa > xb ? -1 : 1;
      const fa = a.firstXpBlockByDay[day - 1] ?? 0n, fb = b.firstXpBlockByDay[day - 1] ?? 0n;
      if (fa !== fb) return fa < fb ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
  return rows.map((p, i) => ({ rank: i + 1, id: p.id, xp: p.xpByDay[day - 1] }));
}
