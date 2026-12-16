/**
 * Invite links: the rules, as pure functions (the Redis and chain reads live in referralStore.ts).
 *
 * A player's invite link is https://blockslide.app/?ref=<their wallet address>. The visitor's
 * device keeps the first ref it sees (hooks/useRefCapture.ts) and sends it with its first sign-in
 * (hooks/usePlayerRegistration.ts). The server records the invite only when:
 *  - the signing-in wallet is brand new: not in the sign-in registry and with no event on the game
 *    contract, so an existing player can never be claimed by someone else's link;
 *  - it is not the inviter's own wallet;
 *  - the inviter is a real player (signed in before, or active on chain);
 *  - the wallet has no invite recorded yet: the first one is permanent.
 *
 * Each inviter has two counts. Joined: wallets recorded through their link. Played: of those, the
 * wallets that have started a game on the contract. Played can't be inflated by scripted sign-ins,
 * because every wallet it counts paid gas for a transaction, so rankings use it.
 *
 * What counts toward payment is stricter (rules version 2, referralProgress below): a referral counts
 * once the invited wallet is GoodDollar-verified and has started at least REFERRAL_MIN_GAMES games
 * on at least REFERRAL_MIN_DAYS different UTC days, counting only games started at least
 * REFERRAL_WAIT_HOURS after the referral was recorded. New requests are also limited by
 * requestLimit. Requests made before version 2 keep the rules they were made under.
 */
import { EVENT_BIT, blockDay, unixToBlock } from "./stats/config";
import type { AddrRow, SessionLog } from "./stats/state";

/** Redis hash: invitee address (lowercase) -> JSON ReferralRecord. Written with HSETNX: first wins. */
export const REFERRALS_KEY = "referrals:v1:by-invitee";

export interface ReferralRecord {
  /** Inviter's address, lowercase. */
  referrer: string;
  /** When the invitee first signed in, ms since epoch. */
  at: number;
}

export type ReferralOutcome =
  | "recorded"
  /** This wallet already has an inviter. */
  | "already_referred"
  /** Not a brand-new wallet: it signed in before or has activity on chain. */
  | "not_new"
  | "self"
  /** The ref isn't a wallet address. */
  | "invalid"
  /** The inviter has never signed in or played. */
  | "unknown_referrer";

/** Lowercase address, or null when `v` isn't one. */
export function normalizeAddress(v: unknown): string | null {
  return typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : null;
}

/** Everything but the final write: "ok" means the invite may be recorded. */
export function decideReferral(input: {
  invitee: string;
  referrer: string | null;
  inviteeInRegistry: boolean;
  inviteeOnChain: boolean;
  referrerKnown: boolean;
}): Exclude<ReferralOutcome, "recorded" | "already_referred"> | "ok" {
  if (!input.referrer) return "invalid";
  if (input.referrer === input.invitee) return "self";
  if (input.inviteeInRegistry || input.inviteeOnChain) return "not_new";
  if (!input.referrerKnown) return "unknown_referrer";
  return "ok";
}

const SESSION_BIT = 1 << EVENT_BIT.SessionStarted;

/** Whether this wallet's activity row includes starting a game. */
export function startedAGame(row: AddrRow | undefined): boolean {
  return !!row && (row[4] & SESSION_BIT) !== 0;
}

// ── What makes a referral count toward payment ────────────────────────────────

/** The rules requests are checked under. Requests saved without `rules` were made under version 1 (played and verified). */
export const RULES_VERSION = 2;
/** When rules version 2 went live: PR #103's Production deployment, 7 Dec 2026 17:29:00 UTC. */
export const RULES_V2_LIVE_AT = Date.parse("2026-12-07T17:29:00Z");
/**
 * `rules` of a payout request an admin created by hand (scripts/manual-referral-payout.ts) instead of
 * the player requesting it: the owner approved paying its referrals outside the referral rules, so the
 * admin page shows it as a manual one-off and doesn't re-check its referrals against any rules.
 */
export const MANUAL_ONEOFF_RULES = "manual-oneoff-2026-12";
export const REFERRAL_MIN_GAMES = 3;
export const REFERRAL_MIN_DAYS = 2;
export const REFERRAL_WAIT_HOURS = 48;

/** The rule a referral must meet, in the words players see (invite card, How to Play, request errors). */
export const REFERRAL_RULE_TEXT =
  `A referral counts once the player you invited is verified with GoodDollar and has played at least ${REFERRAL_MIN_GAMES} games ` +
  `on at least ${REFERRAL_MIN_DAYS} different days, starting ${REFERRAL_WAIT_HOURS} hours after they joined.`;

export interface ReferralProgress {
  /** Games started at least REFERRAL_WAIT_HOURS after the referral was recorded (the latest few are kept, so this stops at 9). */
  games: number;
  /** How many different UTC days those games were on (stops at 3). */
  days: number;
  /** true: the games part is met. false: not (yet). null: can't tell, because the game history isn't loaded back that far yet. */
  qualified: boolean | null;
  /** When games start counting, ms since epoch. */
  countsFrom: number;
}

/**
 * Whether an invited wallet's games meet the bar: at least REFERRAL_MIN_GAMES started on at least
 * REFERRAL_MIN_DAYS different UTC days, counting only games started REFERRAL_WAIT_HOURS or more
 * after the referral was recorded (`recordedAt`, ms). `log` is the stats aggregate's session log
 * (null when it can't be read); verification is checked separately.
 */
export function referralProgress(invitee: string, recordedAt: number, log: SessionLog | null, now: number): ReferralProgress {
  const countsFrom = recordedAt + REFERRAL_WAIT_HOURS * 3_600_000;
  const cutoff = unixToBlock(countsFrom / 1000);
  const counted = (log?.wallets[invitee] ?? []).filter((b) => b >= cutoff);
  const games = counted.length;
  const days = new Set(counted.map(blockDay)).size;
  let qualified: boolean | null;
  if (games >= REFERRAL_MIN_GAMES && days >= REFERRAL_MIN_DAYS) qualified = true;
  else if (now < countsFrom) qualified = false; // nothing counts yet, whatever the history
  else if (!log || log.coveredFrom > cutoff) qualified = null; // games since the cutoff aren't all loaded yet
  else qualified = false;
  return { games, days, qualified, countsFrom };
}

export interface InviterCounts {
  address: string;
  joined: number;
  played: number;
  /** Invitees verified with GoodDollar (one person, one wallet) right now. */
  verified: number;
  /** Invitees that count toward payment: `qualified` (the referral rules) AND verified. */
  eligible: number;
}

/**
 * Counts per inviter. `played(invitee)` says whether that invitee has started a game;
 * `verified(invitee)` whether they are GoodDollar-verified (false when unknown); `qualified(invitee)`
 * whether their games meet the referral rules (referralProgress), which with `verified` makes
 * `eligible`. Joined, played and verified are display counts and don't depend on the rules.
 */
export function countByInviter(
  records: Record<string, ReferralRecord>,
  played: (invitee: string) => boolean,
  verified: (invitee: string) => boolean = () => false,
  qualified: (invitee: string) => boolean = played,
): Map<string, InviterCounts> {
  const out = new Map<string, InviterCounts>();
  for (const [invitee, rec] of Object.entries(records)) {
    const row = out.get(rec.referrer) ?? { address: rec.referrer, joined: 0, played: 0, verified: 0, eligible: 0 };
    const v = verified(invitee);
    row.joined += 1;
    if (played(invitee)) row.played += 1;
    if (v) row.verified += 1;
    if (v && qualified(invitee)) row.eligible += 1;
    out.set(rec.referrer, row);
  }
  return out;
}

/** Ranked by played, then joined, then address, so the order is stable. */
export function rankInviters(counts: Iterable<InviterCounts>, limit: number): InviterCounts[] {
  return [...counts]
    .sort((a, b) => b.played - a.played || b.joined - a.joined || a.address.localeCompare(b.address))
    .slice(0, limit);
}

/** Records come from Redis as JSON strings; anything unreadable is skipped, never guessed. */
export function parseRecords(raw: Record<string, string>): Record<string, ReferralRecord> {
  const out: Record<string, ReferralRecord> = {};
  for (const [invitee, json] of Object.entries(raw)) {
    try {
      const r = JSON.parse(json) as Partial<ReferralRecord>;
      const referrer = normalizeAddress(r.referrer);
      if (referrer && typeof r.at === "number" && normalizeAddress(invitee)) out[invitee.toLowerCase()] = { referrer, at: r.at };
    } catch { /* skip */ }
  }
  return out;
}

// ── Viewing your own invitees ─────────────────────────────────────────────────
// Who a player invited is shown only to that player, so they prove the wallet is theirs by signing
// this message (free, no transaction). A signature is accepted for SIGN_WINDOW_MS after issuedAt.

export const SIGN_WINDOW_MS = 10 * 60 * 1000;
/** Allowance for a device clock running ahead of the server. */
const CLOCK_SKEW_MS = 2 * 60 * 1000;

export function inviteListMessage(address: string, issuedAt: string): string {
  return `BlockSlide: show the players I invited\nWallet: ${address.toLowerCase()}\nIssued: ${issuedAt}`;
}

export function issuedAtIsFresh(issuedAt: unknown, now: number): boolean {
  if (typeof issuedAt !== "string") return false;
  const t = Date.parse(issuedAt);
  return Number.isFinite(t) && t <= now + CLOCK_SKEW_MS && now - t <= SIGN_WINDOW_MS;
}

// ── Referral payments ─────────────────────────────────────────────────────────
// A referral earns REFERRAL_REWARD_G once it counts (referralProgress, plus GoodDollar
// verification). A player requests payment for referrals that count and aren't in a request yet,
// from MIN_PAYOUT_REFERRALS of them (26,350 G$), at most one request every REQUEST_EVERY_DAYS and
// at most MAX_PAID_REFERRALS paid referrals in any PAID_WINDOW_DAYS (requestLimit). Requests are
// reviewed and paid by the owner by hand, and can be refused; a referral in a pending or paid
// request can't be requested again, and a rejected request releases its referrals.

export const REFERRAL_REWARD_G = 2_635;
export const MIN_PAYOUT_REFERRALS = 10;
export const MIN_PAYOUT_G = REFERRAL_REWARD_G * MIN_PAYOUT_REFERRALS;

/** Redis hash: request id -> JSON PayoutRequest. */
export const PAYOUTS_KEY = "payouts:v1:requests";
export const REQUEST_EVERY_DAYS = 7;
export const MAX_PAID_REFERRALS = 20;
export const PAID_WINDOW_DAYS = 30;

/** Shown wherever the rules are listed: payments are checked by people, not automatic. */
export const REFERRAL_REVIEW_TEXT = "Rewards are reviewed and can be refused for coordinated or fake referrals.";

/** The referral rules in plain words, one per line, as the Invite card and How to Play list them. */
export const REFERRAL_RULES: readonly string[] = [
  `A friend you invite counts once they are verified with GoodDollar and have played at least ${REFERRAL_MIN_GAMES} games ` +
    `on at least ${REFERRAL_MIN_DAYS} different days (days run midnight to midnight UTC).`,
  `Only games they start from ${REFERRAL_WAIT_HOURS} hours after joining through your link count.`,
  `Each friend who counts earns you ${REFERRAL_REWARD_G.toLocaleString("en-US")} G$. You can ask to be paid once ${MIN_PAYOUT_REFERRALS} count.`,
  `You can request a payment once every ${REQUEST_EVERY_DAYS} days, and be paid for up to ${MAX_PAID_REFERRALS} friends in any ${PAID_WINDOW_DAYS} days.`,
  REFERRAL_REVIEW_TEXT,
];
/** Redis hash: invitee address -> id of the pending or paid request that includes them. */
export const CLAIMED_KEY = "payouts:v1:claimed";

export type PayoutStatus = "pending" | "paid" | "rejected";

export interface PayoutRequest {
  id: string;
  /** Inviter, lowercase. */
  inviter: string;
  /** Wallet the inviter asked to be paid in, lowercase. */
  payTo: string;
  /** The referrals this request pays for. */
  invitees: string[];
  count: number;
  /** Whole G$. */
  amountG: number;
  rewardPerReferralG: number;
  status: PayoutStatus;
  createdAt: number;
  decidedAt?: number;
  /** Payment transaction, checked on chain before the request was marked paid. */
  txHash?: string;
  /** G$ (in wei) that the payment transaction sent to `payTo`. */
  paidWei?: string;
  /** Admin wallet that marked it paid or rejected it ("owner key" when done with the export key). */
  decidedBy?: string;
  /** Owner's note, e.g. why a request was rejected. */
  note?: string;
  /** The inviter's counts when they asked. */
  snapshot: { joined: number; played: number; verified: number; eligible: number };
  /**
   * The rules the request was made under (RULES_VERSION). Absent: version 1, played and verified.
   * MANUAL_ONEOFF_RULES: created by an admin script with the owner's approval, outside the rules.
   */
  rules?: number | typeof MANUAL_ONEOFF_RULES;
}

/** Whether this request is a manual one-off created by an admin (MANUAL_ONEOFF_RULES). */
export const isManualOneOff = (r: { rules?: unknown }): boolean => r.rules === MANUAL_ONEOFF_RULES;

export const payoutAmountG = (count: number) => count * REFERRAL_REWARD_G;

/** Referrals that may go into a new request: qualified (referralProgress), verified, and not in a pending or paid request. */
export function claimableInvitees(
  invitees: string[],
  qualified: (invitee: string) => boolean,
  verified: (invitee: string) => boolean,
  claimed: Record<string, string>,
): string[] {
  return invitees.filter((i) => !claimed[i] && qualified(i) && verified(i));
}

const DAY_MS = 86_400_000;

export interface RequestLimit {
  /** How many referrals a request made now may include (0 while blocked). */
  room: number;
  /** Why a request can't be made now, and from when it can. */
  blocked: null | { reason: "cooldown" | "cap"; until: number };
}

/**
 * The limits on a new request from `inviter`, from their earlier requests (every status, including
 * those made before these rules):
 *  - one request every REQUEST_EVERY_DAYS days, counted from the last request's creation;
 *  - at most MAX_PAID_REFERRALS referrals paid in any PAID_WINDOW_DAYS days, counted from when each
 *    request was marked paid. A request needs MIN_PAYOUT_REFERRALS, so with less room than that left
 *    the player waits until enough of the window frees up.
 */
export function requestLimit(inviter: string, requests: PayoutRequest[], now: number): RequestLimit {
  const mine = requests.filter((r) => r.inviter === inviter);
  const last = mine.reduce((m, r) => Math.max(m, r.createdAt), -Infinity);
  const cooldownUntil = last + REQUEST_EVERY_DAYS * DAY_MS;

  const window = PAID_WINDOW_DAYS * DAY_MS;
  const paid = mine
    .filter((r) => r.status === "paid")
    .map((r) => ({ at: r.decidedAt ?? r.createdAt, n: r.count }))
    .filter((p) => p.at > now - window)
    .sort((a, b) => a.at - b.at);
  let used = paid.reduce((s, p) => s + p.n, 0);
  const room = Math.max(0, MAX_PAID_REFERRALS - used);
  let capUntil: number | null = null;
  if (room < MIN_PAYOUT_REFERRALS) {
    for (const p of paid) {
      used -= p.n;
      if (MAX_PAID_REFERRALS - used >= MIN_PAYOUT_REFERRALS) { capUntil = p.at + window; break; }
    }
  }

  const coolingDown = now < cooldownUntil;
  if (!coolingDown && capUntil === null) return { room, blocked: null };
  const reason = capUntil !== null && (!coolingDown || capUntil > cooldownUntil) ? "cap" : "cooldown";
  return { room: 0, blocked: { reason, until: reason === "cap" ? (capUntil as number) : cooldownUntil } };
}

/**
 * A referral's status as read now: each part true, false, or null when it couldn't be read.
 * `qualified` is the games part of the current rules; it's set only for requests made under them.
 */
export interface ReferralCheck { played: boolean | null; verified: boolean | null; qualified?: boolean | null }

/**
 * Whether a referral is eligible now: false if any part is false, null if any is unknown. A
 * request made under the current rules is checked on `qualified`; an older one on `played`.
 */
export function eligibleNow(c: ReferralCheck): boolean | null {
  const games = c.qualified === undefined ? c.played : c.qualified;
  if (games === false || c.verified === false) return false;
  return games === true && c.verified === true ? true : null;
}

/** How many of a request's referrals are eligible now, not eligible now, and couldn't be checked. */
export function recheckSummary(checks: ReferralCheck[]): { eligible: number; notEligible: number; unknown: number } {
  const out = { eligible: 0, notEligible: 0, unknown: 0 };
  for (const c of checks) {
    const e = eligibleNow(c);
    if (e === true) out.eligible++; else if (e === false) out.notEligible++; else out.unknown++;
  }
  return out;
}

/** What an admin signs to open the admin pages (lib/adminSession.ts). */
export function adminLoginMessage(address: string, issuedAt: string): string {
  return `BlockSlide: admin sign-in\nWallet: ${address.toLowerCase()}\nIssued: ${issuedAt}`;
}

export function payoutRequestMessage(address: string, payTo: string, issuedAt: string): string {
  return `BlockSlide: request my referral payment\nWallet: ${address.toLowerCase()}\nPay to: ${payTo.toLowerCase()}\nIssued: ${issuedAt}`;
}

export function parsePayout(json: string): PayoutRequest | null {
  try {
    const r = JSON.parse(json) as PayoutRequest;
    return r && typeof r.id === "string" && normalizeAddress(r.inviter) && Array.isArray(r.invitees) ? r : null;
  } catch {
    return null;
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const gFmt = (n: number) => n.toLocaleString("en-US");

/** The Telegram message (HTML parse mode) the owner receives for a new request. */
export function payoutNotification(req: PayoutRequest, username: string | null, siteUrl: string): string {
  const who = username ? `${esc(username)} (<code>${req.inviter}</code>)` : `<code>${req.inviter}</code>`;
  const s = req.snapshot;
  return [
    "💸 <b>Referral payment request</b>",
    "",
    `<b>Player:</b> ${who}`,
    `<b>Amount:</b> ${gFmt(req.amountG)} G$ (${req.count} × ${gFmt(req.rewardPerReferralG)} G$)`,
    `<b>Pay to:</b> <code>${req.payTo}</code>${req.payTo === req.inviter ? " (their own wallet)" : " (a different wallet)"}`,
    "",
    `<b>Referrals:</b> ${s.joined} joined · ${s.played} played · ${s.verified} verified · ${s.eligible} ${isManualOneOff(req) ? "in this manual one-off" : req.rules ? "count (verified, 3+ games on 2+ days after 48 h)" : "played and verified"}`,
    `<b>In this request:</b> ${req.count}`,
    "",
    `Request <code>${req.id}</code> · ${new Date(req.createdAt).toISOString().replace("T", " ").slice(0, 16)} UTC`,
    `<a href="${siteUrl}/profile/${req.inviter}">Profile</a> · <a href="${siteUrl}/admin/payouts">Review requests</a>`,
  ].join("\n");
}

// ── Export for the owner ──────────────────────────────────────────────────────

export interface ExportRow {
  inviter: string;
  inviterUsername: string | null;
  invitee: string;
  inviteeUsername: string | null;
  joinedAt: string;
  /** null when wallet activity couldn't be read. */
  played: boolean | null;
  /** null when verification couldn't be read. */
  verified: boolean | null;
  /** Status of the payment request that includes this referral, if any. */
  payout: PayoutStatus | null;
}

const csvCell = (v: string | boolean | null): string => {
  const s = v === null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function referralsCsv(rows: ExportRow[]): string {
  const header = ["inviter", "inviter_username", "invitee", "invitee_username", "joined_at", "played", "verified", "payout"];
  const lines = rows.map((r) => [r.inviter, r.inviterUsername, r.invitee, r.inviteeUsername, r.joinedAt, r.played, r.verified, r.payout].map(csvCell).join(","));
  return [header.join(","), ...lines].join("\n") + "\n";
}

/** Constant-time comparison for the export secret. */
export function secretMatches(given: string | null, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
