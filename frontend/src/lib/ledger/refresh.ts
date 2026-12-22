/**
 * One bounded catch-up of the G$ ledger (server only). The caller holds the ledger lock.
 *
 * 1. Referral payouts marked Paid that aren't counted yet, first and with at most a fifth of the
 *    budget, so a long scan (the backfill) can never leave them waiting.
 * 2. Chain entries: scan forward from the checkpoint (from the deployment block on the first run,
 *    which is the backfill), on a copy, then save only if the stored value hasn't changed. Once caught
 *    up, leftover time re-reads old history a few chunks at a time (the sweep).
 * 3. Send G$ withdrawals still pending confirmation.
 */
import { checkCampaignPayouts } from "./payouts";
import { checkReferralPayouts } from "./referrals";
import { backfillNewKinds, defaultScanOptions, headBlock, scanForward, sweep, type ScanResult } from "./scan";
import type { LedgerState } from "./state";
import { createLedgerIfMissing, loadLedger, saveLedger, type LedgerLoad, type Redis, type SaveResult } from "./store";
import { recheckPending } from "./withdrawals";

export type LedgerRefresh =
  | { status: "not_loaded"; load: Exclude<LedgerLoad, { status: "ok" | "missing" }> }
  | { status: "failed"; state: LedgerState; error: string }
  | {
      status: "scanned"; state: LedgerState; head: number; scan: ScanResult; sweep: { chunks: number; added: number }; newKinds: { chunks: number; added: number; done: boolean };
      save: SaveResult | "nothing_new"; referrals: { checked: number; added: number } | null; payouts: { checked: number; added: number } | null; pending: { checked: number; counted: number; dropped: number } | null;
    };

const SWEEP_CHUNKS = Number(process.env.LEDGER_SWEEP_CHUNKS ?? 8);

export async function refreshLedger(redis: Redis, budgetMs: number, maxChunks?: number): Promise<LedgerRefresh> {
  let load = await loadLedger(redis);
  if (load.status === "missing") load = await createLedgerIfMissing(redis);
  if (load.status !== "ok") return { status: "not_loaded", load: load as Exclude<LedgerLoad, { status: "ok" | "missing" }> };

  const started = Date.now();
  // The scan stops at four fifths of the budget; the payout checks run before it, within the first
  // fifth, and the withdrawal checks after it, in whatever is left.
  const opts = defaultScanOptions(Math.floor(budgetMs * 0.8), maxChunks);
  const referrals = await checkReferralPayouts(redis, opts.clients, started + Math.floor(budgetMs * 0.2))
    .catch((e) => { console.error("[ledger] referral check failed:", (e as Error).message); return null; });
  const payouts = await checkCampaignPayouts(redis, opts.clients, started + Math.floor(budgetMs * 0.2))
    .catch((e) => { console.error("[ledger] campaign payout check failed:", (e as Error).message); return null; });
  const work = structuredClone(load.state);
  let head: number, scan: ScanResult, swept = { chunks: 0, added: 0 };
  let newKinds = { chunks: 0, added: 0, done: false };
  try {
    head = await headBlock(opts.clients);
    work.headSeen = Math.max(work.headSeen ?? 0, head);
    scan = await scanForward(work, head, opts);
    // The UBI and daily-reward backfill runs before the sweep, within this refresh's budget.
    newKinds = await backfillNewKinds(work, { ...opts, maxChunks: Math.max(0, opts.maxChunks - scan.chunks) });
    if (scan.caughtUp && Date.now() < opts.deadline) swept = await sweep(work, { ...opts, maxChunks: SWEEP_CHUNKS });
  } catch (err) {
    return { status: "failed", state: load.state, error: (err as Error).message };
  }
  const save = scan.chunks > 0 || swept.chunks > 0 || newKinds.chunks > 0 ? await saveLedger(redis, work, load.raw) : "nothing_new";

  const deadline = started + budgetMs;
  const pending = await recheckPending(redis, opts.clients, deadline).catch((e) => { console.error("[ledger] pending recheck failed:", (e as Error).message); return null; });
  return { status: "scanned", state: work, head, scan, sweep: swept, newKinds, save, referrals, payouts, pending };
}
