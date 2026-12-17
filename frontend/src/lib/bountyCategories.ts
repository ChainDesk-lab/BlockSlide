/**
 * The public shape of a bounty's categories (Shoppers, Daily players, the daily leaderboard), built from
 * the activity summary (lib/bountyActivity), GoodDollar verification and usernames. Pure, so the page API
 * and the admin export compute the same lists.
 *
 * Eligibility: team wallets never appear. A wallet known to be unverified is listed (so players can see
 * their progress) but never counts as a qualifier. While the bounty is live, verification is today's and
 * the lists are provisional; after it ends, it's read at the bounty's last block (verifiedAtEnd).
 */
import type { BountyCategories } from "../config/bounties";
import { currentRun, dailyBoard, equalShare, longestRun, type PlayerActivity } from "./bountyActivity";

export const DAILY_TOP = 10;

export interface CategoryPlayer {
  id: string;
  username: string | null;
  verified: boolean | null;
}
export interface ShopperRow extends CategoryPlayer { purchases: number; qualified: boolean }
export interface DailyPlayerRow extends CategoryPlayer {
  /** The run still going today (or ending on the last day once the bounty is over). */
  currentRun: number;
  bestRun: number;
  /** One entry per bounty day so far: played or not. */
  days: boolean[];
  qualified: boolean;
}
export interface DailyBoardRow extends CategoryPlayer { rank: number; xp: string }
export interface DayBoard {
  day: number;
  start: string;
  end: string;
  /** The full board for the day, most XP first (eligible players only). */
  rows: DailyBoardRow[];
  final: boolean;
}

export interface PublicCategories {
  id: string;
  status: "upcoming" | "live" | "ended";
  /** ISO start of each bounty day, plus the end. */
  dayStarts: string[];
  /** The current bounty day (1-based) while live; the last day once ended; null before. */
  today: number | null;
  /** When the daily board next resets (the next day's start) while live. */
  nextResetAt: string | null;
  scan: { complete: boolean; verificationAvailable: boolean; provisional: boolean };
  /** `final`: the team confirmed this pool's winners (ended bounty); the lists are exactly those wallets. */
  shoppers?: { minPurchases: number; poolG: number; qualifiers: number; shareG: number | null; players: ShopperRow[]; final: boolean };
  dailyPlayers?: { consecutiveDays: number; poolG: number; qualifiers: number; shareG: number | null; players: DailyPlayerRow[]; final: boolean };
  daily?: DayBoard[];
}

export interface CategoryInput {
  id: string;
  status: "live" | "ended";
  categories: BountyCategories;
  dayStarts: number[]; // ms, days + 1 entries
  today: number; // 1-based; the last day once ended
  now: number;
  players: Map<string, PlayerActivity>;
  verified: Map<string, boolean | null>;
  names: Map<string, string | null>;
  isTeam: (id: string) => boolean;
  scanComplete: boolean;
}

export function buildCategories(input: CategoryInput): PublicCategories {
  const { categories: cat, players, verified, names, isTeam, today } = input;
  const days = input.dayStarts.length - 1;
  const who = (id: string): CategoryPlayer => ({ id, username: names.get(id) ?? null, verified: verified.get(id) ?? null });
  const candidates = [...players.values()].filter((p) => !isTeam(p.id));
  const verificationAvailable = candidates.every((p) => verified.get(p.id) !== null && verified.get(p.id) !== undefined);
  const out: PublicCategories = {
    id: input.id,
    status: input.status,
    dayStarts: input.dayStarts.map((t) => new Date(t).toISOString()),
    today,
    nextResetAt: input.status === "live" ? new Date(input.dayStarts[Math.min(today, days)]).toISOString() : null,
    scan: { complete: input.scanComplete, verificationAvailable, provisional: input.status === "live" || !input.scanComplete || !verificationAvailable },
  };

  // Once an ended bounty has team-confirmed winners for a pool, that pool is final: exactly those wallets,
  // each sharing it equally, whatever the scan read. The scan doesn't decide who won.
  const confirmed = input.status === "ended" ? cat.confirmed : undefined;

  if (cat.shoppers) {
    const min = cat.shoppers.minPurchases;
    const winners = confirmed?.shoppers;
    const rows: ShopperRow[] = winners
      ? winners.map((w) => {
          const id = w.address.toLowerCase();
          return { id, username: w.username || null, verified: true, purchases: players.get(id)?.purchases ?? 0, qualified: true };
        })
      : candidates
          .filter((p) => p.purchases > 0)
          .map((p) => ({ ...who(p.id), purchases: p.purchases, qualified: p.purchases >= min && verified.get(p.id) === true }));
    rows.sort((a, b) => b.purchases - a.purchases || (a.id < b.id ? -1 : 1));
    const q = winners ? rows.length : rows.filter((r) => r.qualified).length;
    out.shoppers = { minPurchases: min, poolG: cat.shoppers.poolG, qualifiers: q, shareG: equalShare(cat.shoppers.poolG, q), players: rows, final: !!winners };
  }

  if (cat.dailyPlayers) {
    const need = cat.dailyPlayers.consecutiveDays;
    const winners = confirmed?.dailyPlayers;
    const dayFlags = (playDays: number[]) => Array.from({ length: Math.min(today, days) }, (_, i) => playDays.includes(i + 1));
    const rows: DailyPlayerRow[] = winners
      ? winners.map((w) => {
          const id = w.address.toLowerCase();
          const playDays = players.get(id)?.playDays ?? [];
          return {
            id, username: w.username || null, verified: true,
            currentRun: currentRun(playDays, today), bestRun: longestRun(playDays), days: dayFlags(playDays), qualified: true,
          };
        })
      : candidates
          .filter((p) => p.playDays.length > 0)
          .map((p) => {
            const best = longestRun(p.playDays);
            return {
              ...who(p.id),
              currentRun: currentRun(p.playDays, today),
              bestRun: best,
              days: dayFlags(p.playDays),
              qualified: best >= need && verified.get(p.id) === true,
            };
          });
    // Confirmed winners keep the config order; otherwise rank by run length.
    if (!winners) rows.sort((a, b) => Number(b.qualified) - Number(a.qualified) || b.currentRun - a.currentRun || b.bestRun - a.bestRun || (a.id < b.id ? -1 : 1));
    const q = winners ? rows.length : rows.filter((r) => r.qualified).length;
    out.dailyPlayers = { consecutiveDays: need, poolG: cat.dailyPlayers.poolG, qualifiers: q, shareG: equalShare(cat.dailyPlayers.poolG, q), players: rows, final: !!winners };
  }

  if (cat.dailyLeaderboard) {
    const eligible = (id: string) => !isTeam(id) && verified.get(id) !== false;
    out.daily = Array.from({ length: Math.min(today, days) }, (_, i) => {
      const day = i + 1;
      return {
        day,
        start: new Date(input.dayStarts[i]).toISOString(),
        end: new Date(input.dayStarts[i + 1]).toISOString(),
        final: input.status === "ended" || day < today,
        rows: dailyBoard(candidates, day, eligible).map((r) => ({ ...who(r.id), rank: r.rank, xp: r.xp.toString() })),
      };
    });
  }
  return out;
}

/** Before the bounty starts: the days and the rules, no lists. */
export function upcomingCategories(id: string, dayStartsMs: number[]): PublicCategories {
  return {
    id, status: "upcoming", dayStarts: dayStartsMs.map((t) => new Date(t).toISOString()), today: null,
    nextResetAt: new Date(dayStartsMs[0]).toISOString(),
    scan: { complete: true, verificationAvailable: true, provisional: true },
  };
}
