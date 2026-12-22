/**
 * Ledger figures, derived from the entries (pure). Definitions: ./config.ts.
 *
 * Amounts stay in wei (bigint) until they're serialised as decimal strings; nothing is rounded here.
 * Totals leave out the team's wallets; per-player figures don't.
 */
import { BASE_WEEK, blockToUnix, weekIndexOf, weekIndexToISO } from "../stats/config";
import type { LedgerEntry } from "./state";

export interface Amounts {
  rewards: bigint;
  prizes: bigint;
  referrals: bigint;
  /** Daily rewards paid (V7 at play, V8 on claim). */
  daily: bigint;
  /** rewards + prizes + referrals + daily: what players earned from the game. */
  earned: bigint;
  /** Feedback bounty and X campaign payouts, matched to their transactions. Not earned. */
  campaigns: bigint;
  /** Campus ambassador payouts, matched to their transactions. Not earned. */
  campus: bigint;
  /** earned + campaigns + campus: everything the team paid out. */
  distributed: bigint;
  spent: bigint;
  withdrawn: bigint;
  /** The 5% UBI contribution (not part of earned, spent or withdrawn). */
  ubi: bigint;
}

export interface PlayerAmounts extends Amounts {
  purchases: number;
  withdrawals: number;
  firstBlock: number;
  lastBlock: number;
}

export const zeroAmounts = (): Amounts => ({ rewards: 0n, prizes: 0n, referrals: 0n, daily: 0n, earned: 0n, campaigns: 0n, campus: 0n, distributed: 0n, spent: 0n, withdrawn: 0n, ubi: 0n });

function add(a: Amounts, e: LedgerEntry) {
  const wei = BigInt(e.wei);
  switch (e.kind) {
    case "reward": a.rewards += wei; a.earned += wei; a.distributed += wei; break;
    case "prize": a.prizes += wei; a.earned += wei; a.distributed += wei; break;
    case "referral": a.referrals += wei; a.earned += wei; a.distributed += wei; break;
    case "daily": a.daily += wei; a.earned += wei; a.distributed += wei; break;
    case "campaign": a.campaigns += wei; a.distributed += wei; break;
    case "campus": a.campus += wei; a.distributed += wei; break;
    case "spent": a.spent += wei; break;
    case "withdrawn": a.withdrawn += wei; break;
    case "ubi": a.ubi += wei; break;
  }
}

/** Per-player amounts for every wallet with an entry (team wallets included). */
export function byPlayer(entries: Iterable<LedgerEntry>): Map<string, PlayerAmounts> {
  const out = new Map<string, PlayerAmounts>();
  for (const e of entries) {
    let p = out.get(e.player);
    if (!p) {
      p = { ...zeroAmounts(), purchases: 0, withdrawals: 0, firstBlock: e.block, lastBlock: e.block };
      out.set(e.player, p);
    }
    add(p, e);
    if (e.kind === "spent") p.purchases += 1;
    if (e.kind === "withdrawn") p.withdrawals += 1;
    if (e.block < p.firstBlock) p.firstBlock = e.block;
    if (e.block > p.lastBlock) p.lastBlock = e.block;
  }
  return out;
}

/** Totals over entries at or after `fromBlock` (and at or before `toBlock`), leaving out `excluded` wallets. */
export function totals(entries: Iterable<LedgerEntry>, excluded: ReadonlySet<string>, fromBlock = 0, toBlock = Infinity): Amounts & { players: number } {
  const t = zeroAmounts();
  const players = new Set<string>();
  for (const e of entries) {
    if (e.block < fromBlock || e.block > toBlock || excluded.has(e.player)) continue;
    add(t, e);
    players.add(e.player);
  }
  return { ...t, players: players.size };
}

export interface WeekRow { week: string; earned: bigint; campaigns: bigint; campus: bigint; spent: bigint; withdrawn: bigint; ubi: bigint }

const emptyWeek = (w: number): WeekRow => ({ week: weekIndexToISO(w), earned: 0n, campaigns: 0n, campus: 0n, spent: 0n, withdrawn: 0n, ubi: 0n });

/**
 * Earned, spent and withdrawn per ISO week (Monday 00:00 UTC), team wallets left out, from the first
 * week with any entry up to the week of `headBlock`. Weeks with nothing are kept as zeros.
 */
export function weekly(entries: Iterable<LedgerEntry>, excluded: ReadonlySet<string>, headBlock: number): WeekRow[] {
  const rows = new Map<number, WeekRow>();
  let first = Infinity;
  for (const e of entries) {
    if (excluded.has(e.player)) continue;
    const w = weekIndexOf(blockToUnix(e.block));
    first = Math.min(first, w);
    const row = rows.get(w) ?? emptyWeek(w);
    const wei = BigInt(e.wei);
    if (e.kind === "spent") row.spent += wei;
    else if (e.kind === "withdrawn") row.withdrawn += wei;
    else if (e.kind === "ubi") row.ubi += wei;
    else if (e.kind === "campaign") row.campaigns += wei;
    else if (e.kind === "campus") row.campus += wei;
    else row.earned += wei;
    rows.set(w, row);
  }
  if (first === Infinity) return [];
  const last = Math.max(weekIndexOf(blockToUnix(headBlock)), first);
  const out: WeekRow[] = [];
  for (let w = Math.max(first, BASE_WEEK); w <= last; w++) out.push(rows.get(w) ?? emptyWeek(w));
  return out;
}

/** bigint fields -> decimal strings, for JSON. */
export function serialise<T extends object>(o: T): { [K in keyof T]: T[K] extends bigint ? string : T[K] } {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v])) as never;
}

/** "1234.5" from wei: exact, no rounding, no thousands separator (for CSV). */
export function weiToG(wei: bigint): string {
  const neg = wei < 0n;
  const abs = neg ? -wei : wei;
  const whole = abs / 10n ** 18n;
  const frac = (abs % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

export interface CsvPlayer extends PlayerAmounts { address: string; username: string | null; team: boolean }

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * One row per player, amounts in G$ (exact decimals). A leading =, +, - or @ in a username is quoted with an
 * apostrophe so a spreadsheet can't read it as a formula.
 */
export function ledgerCsv(rows: readonly CsvPlayer[]): string {
  const head = [
    "address", "username", "team_wallet", "earned_total_g", "earned_rewards_g", "earned_prizes_g", "earned_referrals_g", "earned_daily_g",
    "spent_g", "withdrawn_g", "ubi_contribution_g", "purchases", "withdrawals", "first_block", "last_block",
  ];
  const safe = (s: string) => (/^[=+\-@]/.test(s) ? `'${s}` : s);
  const lines = rows.map((r) => [
    r.address, safe(r.username ?? ""), r.team ? "yes" : "no", weiToG(r.earned), weiToG(r.rewards), weiToG(r.prizes), weiToG(r.referrals), weiToG(r.daily),
    weiToG(r.spent), weiToG(r.withdrawn), weiToG(r.ubi), String(r.purchases), String(r.withdrawals), String(r.firstBlock), String(r.lastBlock),
  ].map(csvCell).join(","));
  return [head.join(","), ...lines].join("\n") + "\n";
}
