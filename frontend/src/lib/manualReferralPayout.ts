/**
 * A one-off referral payout an admin creates by hand, outside the referral rules (the owner's decision,
 * 12 Dec 2026): every wallet recorded as joining through the inviter's link before rules version 2 went
 * live (RULES_V2_LIVE_AT), verified or not, at REFERRAL_REWARD_G each. Referrals recorded later stay
 * under the rules, and so does everyone else. scripts/manual-referral-payout.ts runs this.
 *
 * Dry run (the default): reads Redis and prints every referral, when it joined, whether another
 * request already holds it, and the count and total. It writes nothing.
 * Apply: backs up every key it will change to a new timestamped JSON file first, then reserves the
 * referrals (HSETNX, so none can be in two requests) and saves ONE pending request for the inviter
 * with rules MANUAL_ONEOFF_RULES and the approval note, paid to the inviter's own wallet. An admin then
 * pays it and marks it paid on /admin/payouts as usual; rejecting it there releases the referrals.
 *
 * Redis goes through guardedRedis: only HGETALL and GET (reads) and HSETNX and HDEL (writes, on the
 * two payout keys only) are sent; every write is printed before it is sent, with its result after.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLAIMED_KEY, MANUAL_ONEOFF_RULES, PAYOUTS_KEY, REFERRALS_KEY, REFERRAL_REWARD_G, RULES_V2_LIVE_AT,
  isManualOneOff, normalizeAddress, parsePayout, parseRecords, payoutAmountG, startedAGame, type PayoutRequest,
} from "./referrals";
import type { AddrRow } from "./stats/state";

/** The approved one-off: who, which referrals, and the note the admin page shows. */
export const MANUAL_PAYOUT = {
  /** WolGan. Paid to this same wallet. */
  inviter: "0xeb7ec3a71522316582055d0d309d29335dda7134",
  /** Referrals recorded strictly before this count; later ones stay under the rules. */
  cutoff: RULES_V2_LIVE_AT,
  rules: MANUAL_ONEOFF_RULES,
  note: "Approved by Soso: pre-v2 referrals, all joiners",
} as const;

const STATS_KEY = "stats:v1:state";
/** Every key --apply can change. All are backed up before the first write. */
export const TOUCHED_KEYS = [PAYOUTS_KEY, CLAIMED_KEY] as const;
const READS = new Set(["HGETALL", "GET"]);
const WRITES = new Set(["HSETNX", "HDEL"]);

/** Sends one Redis command (node-redis `sendCommand`). */
export type Exec = (args: string[]) => Promise<unknown>;

export interface GuardedRedis {
  hGetAll(key: string): Promise<Record<string, string>>;
  get(key: string): Promise<string | null>;
  hSetNX(key: string, field: string, value: string): Promise<boolean>;
  hDel(key: string, field: string): Promise<number>;
}

/** HGETALL replies as [field, value, …] (RESP2) or a map (RESP3). */
function asHash(reply: unknown): Record<string, string> {
  if (Array.isArray(reply)) {
    const out: Record<string, string> = {};
    for (let i = 0; i < reply.length; i += 2) out[String(reply[i])] = String(reply[i + 1]);
    return out;
  }
  if (reply instanceof Map) return Object.fromEntries([...reply].map(([k, v]) => [String(k), String(v)]));
  return (reply ?? {}) as Record<string, string>;
}

/**
 * The only way this module talks to Redis: any other command, or a write to any key but the two payout
 * keys, throws before anything is sent. Each write is printed before it is sent and its result after.
 */
export function guardedRedis(exec: Exec, log: (line: string) => void): GuardedRedis {
  const send = async (cmd: string, args: string[]): Promise<unknown> => {
    const write = WRITES.has(cmd);
    if (!write && !READS.has(cmd)) throw new Error(`refusing Redis command ${cmd}`);
    if (write && !(TOUCHED_KEYS as readonly string[]).includes(args[0])) throw new Error(`refusing a write to ${args[0]}`);
    if (!write) return exec([cmd, ...args]);
    log(`WRITE ${cmd} ${args.join(" ")}`);
    const result = await exec([cmd, ...args]);
    log(`  -> ${String(result)}`);
    return result;
  };
  return {
    hGetAll: async (key) => asHash(await send("HGETALL", [key])),
    get: async (key) => (await send("GET", [key])) as string | null,
    hSetNX: async (key, field, value) => Number(await send("HSETNX", [key, field, value])) === 1,
    hDel: async (key, field) => Number(await send("HDEL", [key, field])),
  };
}

// ── What would be paid ────────────────────────────────────────────────────────

export type RowStatus = "included" | "joined_after_cutoff" | "already_claimed";

export interface PlanRow {
  invitee: string;
  /** When the referral was recorded, ms. */
  joinedAt: number;
  /** The other request that already holds this referral, if any. */
  claimedBy: { id: string; status: string } | null;
  status: RowStatus;
}

export interface ManualPayoutPlan {
  inviter: string;
  cutoff: number;
  /** Every referral recorded for the inviter, oldest first. */
  rows: PlanRow[];
  /** The referrals the request would pay, oldest first. */
  included: string[];
  count: number;
  amountG: number;
  /** The inviter's counts now, saved with the request (null: couldn't be read). */
  counts: { joined: number; played: number | null; verified: number | null };
  /** Why --apply must not go ahead. Empty when it may. */
  blockers: string[];
}

export interface ManualPayoutState {
  /** The two keys --apply can change, exactly as read: what the backup holds and the plan is made from. */
  raw: Record<(typeof TOUCHED_KEYS)[number], Record<string, string>>;
  records: ReturnType<typeof parseRecords>;
  requests: PayoutRequest[];
  /** Wallet activity from the stats aggregate, or null when it can't be read. */
  addrs: Record<string, AddrRow> | null;
}

/** Everything the plan needs, read once (reads only). */
export async function readManualPayoutState(redis: GuardedRedis): Promise<ManualPayoutState> {
  const [referrals, payouts, claimed, stats] = await Promise.all([
    redis.hGetAll(REFERRALS_KEY), redis.hGetAll(PAYOUTS_KEY), redis.hGetAll(CLAIMED_KEY), redis.get(STATS_KEY),
  ]);
  let addrs: Record<string, AddrRow> | null = null;
  try { addrs = stats ? ((JSON.parse(stats) as { addrs?: Record<string, AddrRow> }).addrs ?? null) : null; } catch { /* unreadable: played unknown */ }
  return {
    raw: { [PAYOUTS_KEY]: payouts, [CLAIMED_KEY]: claimed } as ManualPayoutState["raw"],
    records: parseRecords(referrals),
    requests: Object.values(payouts).map(parsePayout).filter((r): r is PayoutRequest => !!r),
    addrs,
  };
}

/** The inviter's referrals, oldest first. */
export function referralsOf(state: ManualPayoutState, inviter: string): Array<[string, number]> {
  return Object.entries(state.records)
    .filter(([, r]) => r.referrer === inviter)
    .map(([invitee, r]): [string, number] => [invitee, r.at])
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
}

/**
 * Who would be paid: each referral recorded before `cutoff` that no other request holds (pending or
 * paid; a rejected request releases its referrals). `verified` is the GoodDollar status of the
 * inviter's referrals, only for the counts saved with the request; it doesn't decide anything.
 */
export function planManualPayout(
  state: ManualPayoutState,
  config: { inviter: string; cutoff: number },
  verified: Record<string, boolean | null> | null,
): ManualPayoutPlan {
  const inviter = normalizeAddress(config.inviter);
  if (!inviter) throw new Error(`not a wallet address: ${config.inviter}`);
  const claimed = state.raw[CLAIMED_KEY];
  const statusOf = new Map(state.requests.map((r) => [r.id, r.status]));
  const mine = referralsOf(state, inviter);

  const rows: PlanRow[] = mine.map(([invitee, joinedAt]) => {
    const id = claimed[invitee];
    const claimedBy = id ? { id, status: statusOf.get(id) ?? "unknown request" } : null;
    const status: RowStatus = joinedAt >= config.cutoff ? "joined_after_cutoff" : claimedBy ? "already_claimed" : "included";
    return { invitee, joinedAt, claimedBy, status };
  });
  const included = rows.filter((r) => r.status === "included").map((r) => r.invitee);

  const blockers: string[] = [];
  for (const r of state.requests.filter((x) => x.inviter === inviter)) {
    if (r.status === "pending") blockers.push(`He already has a pending request ${r.id} (${new Date(r.createdAt).toISOString()}). Decide it on /admin/payouts first.`);
    else if (r.status === "paid" && isManualOneOff(r)) blockers.push(`A manual one-off for him was already paid: ${r.id}.`);
  }
  if (!included.length) blockers.push("There is no referral to pay.");

  const played = state.addrs ? mine.filter(([i]) => startedAGame(state.addrs?.[i])).length : null;
  const verifiedKnown = verified && mine.every(([i]) => typeof verified[i] === "boolean");
  return {
    inviter,
    cutoff: config.cutoff,
    rows,
    included,
    count: included.length,
    amountG: payoutAmountG(included.length),
    counts: { joined: mine.length, played, verified: verifiedKnown ? mine.filter(([i]) => verified[i] === true).length : null },
    blockers,
  };
}

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const g = (n: number) => n.toLocaleString("en-US");
const REASON: Record<RowStatus, string> = {
  included: "INCLUDED",
  joined_after_cutoff: "excluded: joined after the cutoff",
  already_claimed: "excluded: already in another request",
};

/** The dry-run report, one line per referral, then the totals. */
export function formatPlan(plan: ManualPayoutPlan): string[] {
  const after = plan.rows.filter((r) => r.status === "joined_after_cutoff").length;
  const taken = plan.rows.filter((r) => r.status === "already_claimed").length;
  const known = (n: number | null) => (n === null ? "unknown" : String(n));
  return [
    `Manual one-off referral payout for ${plan.inviter}`,
    `Referrals recorded before ${iso(plan.cutoff)} count, verified or not; later ones stay under the rules.`,
    "",
    ...plan.rows.map((r, i) =>
      `${String(i + 1).padStart(4)}  ${r.invitee}  joined ${iso(r.joinedAt)}  ` +
      `claimed: ${r.claimedBy ? `${r.claimedBy.status} request ${r.claimedBy.id}` : "no"}  ${REASON[r.status]}`),
    "",
    `Referrals recorded: ${plan.rows.length} (played ${known(plan.counts.played)}, verified now ${known(plan.counts.verified)})`,
    `Excluded: ${after} joined after the cutoff, ${taken} already in another request`,
    `Included: ${plan.count} × ${g(REFERRAL_REWARD_G)} G$ = ${g(plan.amountG)} G$, paid to ${plan.inviter}`,
    ...plan.blockers.map((b) => `BLOCKED: ${b}`),
  ];
}

// ── Apply ─────────────────────────────────────────────────────────────────────

/**
 * Writes the keys --apply will change, exactly as read, to a new file named for the inviter and the
 * time (never overwriting one). Returns its path. Throws if it can't, and then nothing is written.
 */
export function writeBackup(dir: string, state: ManualPayoutState, plan: ManualPayoutPlan, requestId: string, now: number): string {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const path = join(dir, `manual-referral-payout-${plan.inviter}-${stamp}.json`);
  const backup = {
    takenAt: new Date(now).toISOString(),
    purpose: "Before scripts/manual-referral-payout.ts --apply: every Redis key it changes, as it was.",
    inviter: plan.inviter,
    willWrite: {
      [PAYOUTS_KEY]: [requestId],
      [CLAIMED_KEY]: plan.included,
    },
    undo: "Reject the request on /admin/payouts (that releases its referrals), or HDEL the fields listed in willWrite.",
    keys: Object.fromEntries(TOUCHED_KEYS.map((k) => [k, { type: "hash", value: state.raw[k] }])),
  };
  writeFileSync(path, JSON.stringify(backup, null, 2) + "\n", { flag: "wx" });
  return path;
}

/** The pending request --apply saves. */
export function manualRequest(plan: ManualPayoutPlan, id: string, now: number, note: string): PayoutRequest {
  return {
    id,
    inviter: plan.inviter,
    payTo: plan.inviter,
    invitees: plan.included,
    count: plan.count,
    amountG: plan.amountG,
    rewardPerReferralG: REFERRAL_REWARD_G,
    status: "pending",
    createdAt: now,
    note,
    snapshot: { joined: plan.counts.joined, played: plan.counts.played ?? 0, verified: plan.counts.verified ?? 0, eligible: plan.count },
    rules: MANUAL_ONEOFF_RULES,
  };
}

/**
 * Reserves the referrals for the request, then saves it, like the player's own request does. If any
 * referral was taken in the meantime, or a write fails, the reservations made here are removed again
 * and it throws: either the whole request exists, or nothing does.
 */
export async function applyManualPayout(redis: GuardedRedis, req: PayoutRequest): Promise<void> {
  const reserved: string[] = [];
  try {
    for (const invitee of req.invitees) {
      if (!(await redis.hSetNX(CLAIMED_KEY, invitee, req.id))) {
        throw new Error(`${invitee} was claimed by another request just now; nothing was saved. Run the dry run again.`);
      }
      reserved.push(invitee);
    }
    if (!(await redis.hSetNX(PAYOUTS_KEY, req.id, JSON.stringify(req)))) throw new Error(`a request with id ${req.id} already exists; nothing was saved.`);
  } catch (e) {
    for (const invitee of reserved) await redis.hDel(CLAIMED_KEY, invitee).catch(() => 0);
    throw e;
  }
}

export interface RunOptions {
  apply: boolean;
  /** Where the backup goes (--apply only). */
  backupDir: string;
  /** GoodDollar verification of these wallets (for the counts saved with the request); null when unreadable. */
  verify: (addresses: string[]) => Promise<Record<string, boolean | null> | null>;
  log: (line: string) => void;
  now?: number;
  newId?: () => string;
  config?: { inviter: string; cutoff: number; note: string };
}

/** The whole run: read, report, and with `apply` back up and create the request. */
export async function runManualPayout(redis: GuardedRedis, opts: RunOptions): Promise<{ plan: ManualPayoutPlan; request: PayoutRequest | null; backupPath: string | null }> {
  const config = opts.config ?? MANUAL_PAYOUT;
  const now = opts.now ?? Date.now();
  const state = await readManualPayoutState(redis);
  const invitees = referralsOf(state, config.inviter.toLowerCase()).map(([i]) => i);
  const verified = invitees.length ? await opts.verify(invitees) : {};
  const plan = planManualPayout(state, config, verified);
  for (const line of formatPlan(plan)) opts.log(line);

  if (!opts.apply) {
    opts.log("");
    opts.log("Dry run: nothing was written. Run again with --apply to create the request.");
    return { plan, request: null, backupPath: null };
  }
  if (plan.blockers.length) throw new Error(`Not applied: ${plan.blockers.join(" ")}`);
  if (plan.counts.verified === null) throw new Error("Not applied: GoodDollar verification couldn't be read from Celo for the saved counts. Run again.");

  const id = opts.newId ? opts.newId() : `manual-${randomUUID()}`;
  const backupPath = writeBackup(opts.backupDir, state, plan, id, now);
  opts.log("");
  opts.log(`Backup written: ${backupPath}`);
  const req = manualRequest(plan, id, now, config.note);
  await applyManualPayout(redis, req);
  opts.log("");
  opts.log(`Created pending request ${id}: ${req.count} referrals, ${g(req.amountG)} G$ to ${req.payTo}.`);
  opts.log("Next: pay it and mark it paid on /admin/payouts. Rejecting it there releases its referrals.");
  return { plan, request: req, backupPath };
}
