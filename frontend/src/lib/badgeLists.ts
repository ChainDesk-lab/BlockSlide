/**
 * Who goes on a list badge's list (docs/design/ACHIEVEMENT_BADGES.md). Pure: frontend/scripts/badge-lists.ts
 * reads the subgraph, the chain and the site, and this decides the list the team reviews before the Safe sets
 * its root. Nothing here reaches the app's pages.
 *
 * Race top 10: the race's final standings in rank order (the bounty page's ranking: race XP, then first seen,
 * then address), skipping team wallets and wallets that weren't GoodDollar-verified at the race's final block,
 * until ten are listed. A wallet whose verification can't be read stops the walk: skipping it could put the
 * wrong wallet on the list. The builder reads verification on two RPCs (agreedReads) and compares the list's
 * first places with the race's paid winners (paidWinnersCheck) for the reviewer.
 *
 * First UBI contribution: every wallet with a UbiContribution event, except team wallets, in order of its
 * first contribution.
 */
import { getAddress } from "viem";
import { OWNER_WALLETS } from "../config/admins";
import { PRIZE_WALLET } from "../config/prizePayouts";
import { FUNDING_WALLET_ADDRESS } from "./constants";
import type { StandingRow } from "./bountyStandings";

export interface RaceListRow {
  rank: number;
  wallet: string;
  username: string | null;
  raceXp: string;
  verified: boolean | null;
}

export interface RaceSkip extends RaceListRow {
  reason: "team wallet" | "not GoodDollar-verified";
}

export interface RaceListResult {
  listed: RaceListRow[];
  skipped: RaceSkip[];
  /** False when a wallet's verification couldn't be read before the list was full; `unreadAt` is that wallet. */
  complete: boolean;
  unreadAt?: RaceListRow;
}

/**
 * The team's wallets, lowercase: the owner wallets (config/admins), the prize wallet (the Safe), the funding
 * wallet, the Safe's signers (read on-chain by the caller) and any `extra` the reviewer names.
 */
export function teamWallets(safeOwners: readonly string[], extra: readonly string[] = []): Set<string> {
  return new Set([...OWNER_WALLETS, PRIZE_WALLET, FUNDING_WALLET_ADDRESS, ...safeOwners, ...extra].map((a) => a.trim().toLowerCase()).filter(Boolean));
}

export function raceBadgeList(
  rows: readonly StandingRow[],
  verified: ReadonlyMap<string, boolean | null>,
  team: ReadonlySet<string>,
  size: number,
): RaceListResult {
  const listed: RaceListRow[] = [];
  const skipped: RaceSkip[] = [];
  for (let i = 0; i < rows.length && listed.length < size; i++) {
    const r = rows[i];
    const id = r.id.toLowerCase();
    const row: RaceListRow = {
      rank: i + 1, wallet: getAddress(id), username: r.username?.trim() || null, raceXp: r.bountyXp.toString(),
      verified: verified.has(id) ? (verified.get(id) ?? null) : null,
    };
    if (team.has(id)) {
      skipped.push({ ...row, reason: "team wallet" });
      continue;
    }
    if (row.verified === null) return { listed, skipped, complete: false, unreadAt: row };
    if (!row.verified) {
      skipped.push({ ...row, reason: "not GoodDollar-verified" });
      continue;
    }
    listed.push(row);
  }
  return { listed, skipped, complete: true };
}

export interface UbiContributionLog {
  buyer: string;
  blockNumber: bigint;
  transactionHash: string;
  logIndex: number;
  amountPaid: bigint;
  contribution: bigint;
}

export interface ContributorRow {
  wallet: string;
  purchases: number;
  /** G$ sent to UBI, in wei. */
  contributed: string;
  firstBlock: number;
  firstTransaction: string;
}

export interface UbiListResult {
  listed: ContributorRow[];
  skipped: (ContributorRow & { reason: "team wallet" })[];
  /** Distinct logs after merging (a log seen twice, e.g. from two sources, counts once). */
  logs: number;
}

export function ubiContributorList(logs: readonly UbiContributionLog[], team: ReadonlySet<string>): UbiListResult {
  const unique = new Map<string, UbiContributionLog>();
  for (const l of logs) unique.set(`${l.transactionHash.toLowerCase()}:${l.logIndex}`, l);
  const byWallet = new Map<string, { purchases: number; contributed: bigint; first: UbiContributionLog }>();
  for (const l of unique.values()) {
    const id = l.buyer.toLowerCase();
    const cur = byWallet.get(id);
    const earlier = !cur || l.blockNumber < cur.first.blockNumber || (l.blockNumber === cur.first.blockNumber && l.logIndex < cur.first.logIndex);
    byWallet.set(id, {
      purchases: (cur?.purchases ?? 0) + 1,
      contributed: (cur?.contributed ?? 0n) + l.contribution,
      first: earlier ? l : cur!.first,
    });
  }
  const rows: ContributorRow[] = [...byWallet.entries()]
    .map(([id, v]) => ({
      wallet: getAddress(id), purchases: v.purchases, contributed: v.contributed.toString(),
      firstBlock: Number(v.first.blockNumber), firstTransaction: v.first.transactionHash.toLowerCase(),
    }))
    .sort((a, b) => a.firstBlock - b.firstBlock || (a.wallet.toLowerCase() < b.wallet.toLowerCase() ? -1 : 1));
  return {
    listed: rows.filter((r) => !team.has(r.wallet.toLowerCase())),
    skipped: rows.filter((r) => team.has(r.wallet.toLowerCase())).map((r) => ({ ...r, reason: "team wallet" as const })),
    logs: unique.size,
  };
}

/**
 * Two RPCs' reads of the same values, merged: a value is kept only when both answered and agree; anything
 * else is null (unknown). Used for the race list's verification at the race's final block.
 */
export function agreedReads<T>(keys: readonly string[], a: readonly (T | null)[], b: readonly (T | null)[]): Map<string, T | null> {
  return new Map(keys.map((k, i) => [k, a[i] !== null && a[i] !== undefined && a[i] === b[i] ? (a[i] as T) : null]));
}

export interface PaidWinnersCheck {
  winners: number;
  /** True when every paid winner sits at its own place in the list. */
  match: boolean;
  places: { place: number; paidWinner: string; paidWinnerName: string; listed: string | null; listedName: string | null; match: boolean }[];
}

/**
 * The list's first places against a race's confirmed (paid) winners, place by place. For the reviewer only: a
 * race's prize rules (e.g. a purchase minimum) can differ from the badge rule, so a difference is reported,
 * not corrected.
 */
export function paidWinnersCheck(
  confirmed: readonly { place: number; address: string; username: string }[],
  listed: readonly { wallet: string; username: string | null }[],
): PaidWinnersCheck {
  const winners = [...confirmed].sort((x, y) => x.place - y.place);
  const places = winners.map((w, i) => {
    const row = listed[i];
    return {
      place: w.place, paidWinner: getAddress(w.address), paidWinnerName: w.username,
      listed: row?.wallet ?? null, listedName: row?.username ?? null,
      match: !!row && row.wallet.toLowerCase() === w.address.toLowerCase(),
    };
  });
  return { winners: winners.length, match: winners.length > 0 && places.every((p) => p.match), places };
}
