/**
 * One bounded catch-up of the stored aggregate, shared by GET /api/stats and the cron route.
 * The caller must already hold the lock.
 *
 * Safety rules:
 * - It only ever builds on an aggregate that was read back successfully ("ok"). A missing,
 *   unreadable, garbled or wrong-version value is reported, never scanned over: scanning an
 *   empty stand-in from genesis and saving it would replace years of history with a few hours.
 * - The scan runs on a copy. If it throws part-way, the last known-good aggregate is returned
 *   untouched, so a half-applied chunk is never served or saved.
 * - The save is conditional on the stored value not having changed since it was read.
 */
import type { StatsState } from "./state";
import { loadState, saveState, type LoadResult, type SaveResult } from "./store";
import { backfillBudget, backfillSessionLog, getHeadBlock, scanForward, type BackfillResult, type ScanResult } from "./scan";

export type RefreshOutcome =
  /** Nothing to build on; nothing was scanned or written. */
  | { status: "not_loaded"; load: Exclude<LoadResult, { status: "ok" }> }
  /** The scan failed; `state` is the aggregate as it was read, unchanged and not re-saved. */
  | { status: "failed"; state: StatsState; error: string }
  | { status: "scanned"; state: StatsState; head: number; result: ScanResult; backfill: BackfillResult | null; save: SaveResult | "nothing_new" };

export async function refreshAggregate(): Promise<RefreshOutcome> {
  const load = await loadState();
  if (load.status !== "ok") return { status: "not_loaded", load };

  const work = structuredClone(load.state);
  try {
    const head = await getHeadBlock();
    const result = await scanForward(work, head);
    // Older session history for the referral rules is filled in only once the aggregate has caught
    // up, with what's left of the run's chunk budget, so it never delays keeping the page current
    // and a refresh never reads more than before.
    const backfill = result.caughtUp ? await backfillSessionLog(work, backfillBudget(result.chunks)) : null;
    const changed = result.chunks > 0 || (backfill?.chunks ?? 0) > 0;
    const save = changed ? await saveState(work, load.raw) : "nothing_new";
    return { status: "scanned", state: work, head, result, backfill, save };
  } catch (err) {
    return { status: "failed", state: load.state, error: (err as Error).message };
  }
}
