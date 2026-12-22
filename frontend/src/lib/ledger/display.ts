/**
 * Wording and formatting for the G$ ledger on the Profile and Stats pages (pure, client-safe).
 * Figures come from /api/ledger (definitions: ./config.ts).
 */
import type { LedgerFeed, PlayerFeed } from "./feed";

/** "1,234.56" from a wei decimal string: two decimals, rounded down, never a float. */
export function formatG(wei: string | bigint): string {
  const v = typeof wei === "bigint" ? wei : BigInt(wei);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const whole = (abs / 10n ** 18n).toLocaleString("en-US");
  const cents = (abs % 10n ** 18n) / 10n ** 16n;
  return `${neg ? "-" : ""}${whole}${cents === 0n ? "" : "." + cents.toString().padStart(2, "0")}`;
}

/** Whole G$ as a number, for charts only (rounded down to cents). */
export const gNumber = (wei: string | bigint) => Number((typeof wei === "bigint" ? wei : BigInt(wei)) / 10n ** 16n) / 100;

export interface CardText { value: string | null; note?: string; muted?: boolean; title?: string }

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** A note added while the backfill hasn't reached the chain head: the figure may still grow. */
export function partialNote(feed: Pick<LedgerFeed, "complete" | "progress">): string | undefined {
  return feed.complete ? undefined : `Still counting past games (${Math.floor(feed.progress * 100)}% read)`;
}

export type LedgerRead =
  | { state: "loading" }
  | { state: "unavailable" }
  | { state: "ok"; feed: LedgerFeed };

/** The three Profile cards: Earned (with its sources), Spent, Withdrawn. */
export function playerCards(read: LedgerRead): { earned: CardText; spent: CardText; withdrawn: CardText } | null {
  if (read.state === "loading") return null;
  if (read.state === "unavailable" || !read.feed.player) {
    const off: CardText = { value: "Unavailable", muted: true, note: "The G$ ledger can't be read right now" };
    return { earned: off, spent: off, withdrawn: off };
  }
  const p: PlayerFeed = read.feed.player;
  const partial = partialNote(read.feed);
  const sources = [
    `Rewards ${formatG(p.rewards)}`,
    `Prizes ${formatG(p.prizes)}`,
    `Referrals ${formatG(p.referrals)}`,
    `Daily ${formatG(p.daily)}`,
  ].join(" · ");
  return {
    earned: { value: formatG(p.earned), note: partial ?? sources, title: `${sources} (G$)` },
    spent: {
      value: formatG(p.spent),
      note: partial ?? (p.purchases ? `${plural(p.purchases, "Shop purchase")}` : "No Shop purchases yet"),
    },
    withdrawn: {
      value: formatG(p.withdrawn),
      note: p.withdrawals ? `${plural(p.withdrawals, "send")} with Send G$` : "Sent out with Send G$ in the app",
    },
  };
}

export interface TotalsRow { label: string; allTime: string; season5: string; sub?: boolean; muted?: boolean }

/**
 * The /stats totals table: Earned (and its sources), the campaign and campus payouts (team outreach, not
 * earned), the total distributed, Spent, Withdrawn, and the UBI row.
 */
export function totalsRows(feed: Pick<LedgerFeed, "totals" | "ubi">): TotalsRow[] {
  const { allTime: a, season5: s } = feed.totals;
  const row = (label: string, k: keyof typeof a, sub = false): TotalsRow => ({ label, allTime: formatG(a[k] as string), season5: formatG(s[k] as string), sub });
  return [
    row("Earned", "earned"),
    row("Milestone rewards", "rewards", true),
    row("Race prizes", "prizes", true),
    row("Referral payouts", "referrals", true),
    row("Daily rewards", "daily", true),
    row("Campaign payouts", "campaigns"),
    row("Campus ambassadors", "campus"),
    row("Total G$ distributed", "distributed"),
    row("Spent in the Shop", "spent"),
    row("Withdrawn with Send G$", "withdrawn"),
    row("UBI contribution (5%)", "ubi"),
  ];
}

/** The weekly chart's series, in whole G$ (cents kept): earned, the two payout lines, spent, withdrawn. */
export function weeklySeries(feed: Pick<LedgerFeed, "weekly">) {
  return {
    weeks: feed.weekly.map((w) => w.week),
    series: [
      { name: "Earned", values: feed.weekly.map((w) => gNumber(w.earned)) },
      { name: "Campaign payouts", values: feed.weekly.map((w) => gNumber(w.campaigns)) },
      { name: "Campus ambassadors", values: feed.weekly.map((w) => gNumber(w.campus)) },
      { name: "Spent", values: feed.weekly.map((w) => gNumber(w.spent)) },
      { name: "Withdrawn", values: feed.weekly.map((w) => gNumber(w.withdrawn)) },
      { name: "UBI contribution", values: feed.weekly.map((w) => gNumber(w.ubi)) },
    ],
  };
}
