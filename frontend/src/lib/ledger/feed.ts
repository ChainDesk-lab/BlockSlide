/**
 * The /api/ledger response, built from the stored ledger (pure). Definitions: ./config.ts.
 *
 * Three sources make one list of entries: the chain-read ledger (rewards, prizes, purchases), the
 * checked referral payouts, and the checked Send G$ withdrawals. Each is keyed by the block and log
 * index of the event behind it; an entry appears once per source.
 */
import { SEASON5_START, SEASON5_START_BLOCK } from "./config";
import type { LedgerEntry, LedgerState } from "./state";
import { byPlayer, serialise, totals, weekly, type Amounts } from "./view";

type Wei = string;
export type AmountsJson = { [K in keyof Amounts]: Wei };

export interface LedgerFeed {
  updatedAt: string;
  checkpointBlock: number;
  headSeen: number | null;
  /** True once the scan has reached the chain head it last saw; figures before that are partial. */
  complete: boolean;
  /** Share of blocks from the deployment block to headSeen that have been read (0 to 1). */
  progress: number;
  season5: { start: string; startBlock: number };
  totals: { allTime: AmountsJson & { players: number }; season5: AmountsJson & { players: number } };
  /** The 5% UBI contribution, all time (wei). */
  ubi: Wei;
  weekly: Array<{ week: string; earned: Wei; spent: Wei; withdrawn: Wei; ubi: Wei }>;
  /** Team wallets left out of totals and the weekly series. */
  excludedWallets: number;
  player?: PlayerFeed;
}

export interface PlayerFeed extends AmountsJson {
  address: string;
  team: boolean;
  purchases: number;
  withdrawals: number;
}

/** Every entry from the three sources. */
export function allEntries(state: LedgerState, referrals: ReadonlyArray<[string, LedgerEntry]>, withdrawals: ReadonlyArray<[string, LedgerEntry]>): LedgerEntry[] {
  const out = new Map<string, LedgerEntry>();
  for (const [k, e] of Object.entries(state.entries)) out.set(`chain:${k}`, e);
  for (const [k, e] of referrals) if (e.kind === "referral") out.set(`referral:${k}`, e);
  for (const [k, e] of withdrawals) if (e.kind === "withdrawn") out.set(`withdrawn:${k}`, e);
  return [...out.values()];
}

/** True once the backfill of the UBI and daily events has reached the checkpoint. */
export function backfilled(state: LedgerState): boolean {
  return state.newKinds !== undefined && state.newKinds.cursor > state.checkpointBlock;
}

export function buildFeed(
  state: LedgerState,
  entries: readonly LedgerEntry[],
  excluded: ReadonlySet<string>,
  address?: string,
): LedgerFeed {
  const head = state.headSeen ?? null;
  const span = head === null ? 0 : head - state.genesisBlock + 1;
  const done = state.checkpointBlock - state.genesisBlock + 1;
  const all = totals(entries, excluded);
  const s5 = totals(entries, excluded, SEASON5_START_BLOCK);
  const feed: LedgerFeed = {
    updatedAt: state.updatedAt,
    checkpointBlock: state.checkpointBlock,
    headSeen: head,
    // Complete only when the scan has reached the head AND the UBI / daily backfill has caught up with the checkpoint.
    complete: head !== null && state.checkpointBlock >= head && backfilled(state),
    progress: span > 0 ? Math.max(0, Math.min(1, done / span)) : 0,
    season5: { start: SEASON5_START, startBlock: SEASON5_START_BLOCK },
    totals: { allTime: serialise(all) as AmountsJson & { players: number }, season5: serialise(s5) as AmountsJson & { players: number } },
    ubi: serialise(all).ubi,
    weekly: weekly(entries, excluded, Math.max(state.checkpointBlock, state.genesisBlock)).map((w) => serialise(w)),
    excludedWallets: excluded.size,
  };
  if (address) {
    const a = address.toLowerCase();
    const p = byPlayer(entries.filter((e) => e.player === a)).get(a);
    feed.player = {
      address: a,
      team: excluded.has(a),
      rewards: (p?.rewards ?? 0n).toString(),
      prizes: (p?.prizes ?? 0n).toString(),
      referrals: (p?.referrals ?? 0n).toString(),
      daily: (p?.daily ?? 0n).toString(),
      ubi: (p?.ubi ?? 0n).toString(),
      earned: (p?.earned ?? 0n).toString(),
      spent: (p?.spent ?? 0n).toString(),
      withdrawn: (p?.withdrawn ?? 0n).toString(),
      purchases: p?.purchases ?? 0,
      withdrawals: p?.withdrawals ?? 0,
    };
  }
  return feed;
}
