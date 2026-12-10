/**
 * Final lists for a bounty with categories, for the admin export (CSV) and the Safe payout file (pure).
 *
 * - Top 5: XP earned in the window (the sum of XpEarned, which equals the race leaderboard's subgraph XP:
 *   checked for all 48 listed players of race 4), among players verified at the end and not on the team.
 *   The race leaderboard breaks exact ties by first-seen time, which the chain scan doesn't have, so a tie
 *   that touches a prize place is marked for the admin to check against the leaderboard.
 * - Shoppers and Daily players: every qualifier, with the equal share of the pool.
 * - Daily top 3: each bounty day's first three (recognition only, no prize).
 */
import type { BountyCategories, PrizePlace } from "../config/bounties";
import { dailyBoard, equalShare, longestRun, type PlayerActivity } from "./bountyActivity";
import type { CeloSender, WalletFunding } from "./funding";

export interface ExportRow {
  category: "top5" | "shoppers" | "daily_players" | "daily_top3";
  day: number | null;
  place: number | null;
  wallet: string;
  username: string | null;
  xp: string | null;
  purchases: number | null;
  bestRun: number | null;
  playDays: string | null;
  /** The prize in G$ (fixed for the Top 5; an equal share, to 0.01 G$, for the pools). */
  prizeG: number | null;
  verifiedAtEnd: boolean | null;
  note: string;
}

export interface ExportInput {
  players: Map<string, PlayerActivity>;
  verified: Map<string, boolean | null>;
  names: Map<string, string | null>;
  isTeam: (id: string) => boolean;
  categories: BountyCategories;
  prizeTable: readonly PrizePlace[];
  days: number;
}

export const totalXp = (p: PlayerActivity) => p.xpByDay.reduce((a, x) => a + x, 0n);

export function finalLists(input: ExportInput): ExportRow[] {
  const { players, verified, names, isTeam, categories: cat, prizeTable } = input;
  const ok = (id: string) => !isTeam(id) && verified.get(id) === true;
  const base = (id: string) => ({ wallet: id, username: names.get(id) ?? null, verifiedAtEnd: verified.get(id) ?? null });
  const rows: ExportRow[] = [];

  // Top 5 by bounty XP.
  const ranked = [...players.values()]
    .filter((p) => ok(p.id) && totalXp(p) > 0n)
    .sort((a, b) => {
      const xa = totalXp(a), xb = totalXp(b);
      if (xa !== xb) return xa > xb ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
  const places = prizeTable.length;
  ranked.slice(0, places).forEach((p, i) => {
    const xp = totalXp(p);
    const tied = ranked.some((q) => q.id !== p.id && totalXp(q) === xp);
    rows.push({
      category: "top5", day: null, place: i + 1, ...base(p.id), xp: xp.toString(), purchases: null, bestRun: null, playDays: null,
      prizeG: prizeTable.find((x) => x.place === i + 1)?.g ?? null,
      note: tied ? "exact XP tie: check the order on the race leaderboard (it breaks ties by first-seen time)" : "",
    });
  });

  if (cat.shoppers) {
    const min = cat.shoppers.minPurchases, pool = cat.shoppers.poolG;
    const q = [...players.values()]
      .filter((p) => ok(p.id) && p.purchases >= min)
      .sort((a, b) => b.purchases - a.purchases || (a.id < b.id ? -1 : 1));
    const share = equalShare(pool, q.length);
    q.forEach((p, i) => rows.push({
      category: "shoppers", day: null, place: i + 1, ...base(p.id), xp: null, purchases: p.purchases, bestRun: null, playDays: null,
      prizeG: share, note: `${p.purchases} paid purchase transactions (${min} needed); ${pool} G$ shared by ${q.length}`,
    }));
  }

  if (cat.dailyPlayers) {
    const need = cat.dailyPlayers.consecutiveDays, pool = cat.dailyPlayers.poolG;
    const q = [...players.values()]
      .filter((p) => ok(p.id) && longestRun(p.playDays) >= need)
      .sort((a, b) => longestRun(b.playDays) - longestRun(a.playDays) || (a.id < b.id ? -1 : 1));
    const share = equalShare(pool, q.length);
    q.forEach((p, i) => rows.push({
      category: "daily_players", day: null, place: i + 1, ...base(p.id), xp: null, purchases: null, bestRun: longestRun(p.playDays),
      playDays: p.playDays.join(" "), prizeG: share, note: `${pool} G$ shared by ${q.length}`,
    }));
  }

  if (cat.dailyLeaderboard) {
    for (let d = 1; d <= input.days; d++) {
      dailyBoard(players.values(), d, ok).slice(0, 3).forEach((r) => rows.push({
        category: "daily_top3", day: d, place: r.rank, ...base(r.id), xp: r.xp.toString(), purchases: null, bestRun: null, playDays: null,
        prizeG: null, note: "recognition only",
      }));
    }
  }
  return rows;
}

const CSV_COLUMNS: Array<[keyof ExportRow, string]> = [
  ["category", "category"], ["day", "day"], ["place", "place"], ["wallet", "wallet"], ["username", "username"], ["xp", "xp"],
  ["purchases", "purchases"], ["bestRun", "best_run"], ["playDays", "play_days"], ["prizeG", "prize_g"],
  ["verifiedAtEnd", "verified_at_end"], ["note", "note"],
];

/** A cell, quoted when needed. A leading = + - @ is prefixed with ' so a spreadsheet never runs it as a formula (usernames are player-chosen). */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function toCsv(rows: readonly ExportRow[], header: string[] = []): string {
  const lines = header.map((h) => "# " + h.replace(/[\r\n]/g, " "));
  lines.push(CSV_COLUMNS.map(([, h]) => h).join(","));
  for (const r of rows) lines.push(CSV_COLUMNS.map(([k]) => csvCell(r[k])).join(","));
  return lines.join("\n") + "\n";
}

// ── Shared-funder check (the referral payouts' Blockscout data and infrastructure rules) ──

export type BountyFundingFlag =
  /** One sender funded two or more qualifiers. */
  | { kind: "shared_funder"; funder: string; qualifiers: string[]; alsoFundedTeam: string[] }
  /** One sender funded a qualifier and a team wallet. */
  | { kind: "shared_with_team"; funder: string; qualifiers: string[]; team: string[] }
  /** A qualifier sent CELO to another qualifier. */
  | { kind: "funded_by_qualifier"; from: string; qualifier: string; celo: number; n: number }
  /** A team wallet sent CELO to a qualifier directly (gasTopUp: the wallet that tops up new email wallets). */
  | { kind: "funded_by_team"; team: string; qualifier: string; celo: number; n: number; gasTopUp: boolean };

/**
 * Flags for the bounty's qualifiers: a funder shared by 2+ qualifiers, or by a qualifier and a team wallet,
 * and CELO sent directly by another qualifier or a team wallet. `infrastructure(address)` skips shared
 * services (the GoodDollar faucet, DEXes, exchanges; see lib/funding). Team wallets are never skipped as
 * infrastructure here; a gas top-up from the funding wallet is marked as such rather than hidden.
 */
export function bountyFundingFlags(input: {
  qualifiers: string[];
  team: readonly string[];
  funding: Record<string, WalletFunding | null>;
  infrastructure: (address: string) => boolean;
  gasWallet: string;
}): BountyFundingFlag[] {
  const q = [...new Set(input.qualifiers.map((a) => a.toLowerCase()))];
  const team = new Set(input.team.map((a) => a.toLowerCase()));
  const qSet = new Set(q);
  const gas = input.gasWallet.toLowerCase();
  const flags: BountyFundingFlag[] = [];
  const toQualifiers = new Map<string, string[]>();
  const toTeam = new Map<string, string[]>();
  const senders = (w: string): Record<string, CeloSender> => input.funding[w]?.senders ?? {};

  for (const w of q) {
    for (const [from, s] of Object.entries(senders(w))) {
      if (from === w) continue;
      if (team.has(from)) flags.push({ kind: "funded_by_team", team: from, qualifier: w, celo: s.celo, n: s.n, gasTopUp: from === gas });
      else if (qSet.has(from)) flags.push({ kind: "funded_by_qualifier", from, qualifier: w, celo: s.celo, n: s.n });
      else toQualifiers.set(from, [...(toQualifiers.get(from) ?? []), w]);
    }
  }
  for (const t of team) {
    for (const from of Object.keys(senders(t))) {
      if (from !== t && !team.has(from)) toTeam.set(from, [...(toTeam.get(from) ?? []), t]);
    }
  }
  for (const [funder, ws] of [...toQualifiers].sort(([a], [b]) => a.localeCompare(b))) {
    if (input.infrastructure(funder)) continue;
    const t = toTeam.get(funder) ?? [];
    if (ws.length >= 2) flags.push({ kind: "shared_funder", funder, qualifiers: ws, alsoFundedTeam: t });
    else if (t.length > 0) flags.push({ kind: "shared_with_team", funder, qualifiers: ws, team: t });
  }
  const order = { shared_funder: 0, shared_with_team: 1, funded_by_qualifier: 2, funded_by_team: 3 } as const;
  return flags.sort((a, b) => order[a.kind] - order[b.kind]);
}

/** Senders worth a Blockscout lookup: anyone (not a qualifier or team wallet) who funded 2+ qualifiers, or a qualifier and a team wallet. */
export function bountyFunderCandidates(qualifiers: string[], team: readonly string[], funding: Record<string, WalletFunding | null>, known: Map<string, string>): string[] {
  const t = new Set(team.map((a) => a.toLowerCase()));
  const qs = new Set(qualifiers.map((a) => a.toLowerCase()));
  const byQ = new Map<string, number>();
  const byT = new Set<string>();
  for (const w of qs) for (const from of Object.keys(funding[w]?.senders ?? {})) if (!qs.has(from) && !t.has(from) && !known.has(from)) byQ.set(from, (byQ.get(from) ?? 0) + 1);
  for (const w of t) for (const from of Object.keys(funding[w]?.senders ?? {})) byT.add(from);
  return [...byQ].filter(([a, n]) => n >= 2 || byT.has(a)).map(([a]) => a).sort();
}
