/**
 * Redis storage for the G$ ledger (server only). Same rules as the stats aggregate (lib/stats/store.ts):
 * - only a value that was read back successfully can be built on and saved;
 * - a save only replaces the exact value it was loaded from (another writer wins, never clobbered);
 * - an unreadable or garbled value is reported and left in place, never scanned over.
 * One difference: the ledger has no separate seed. A key that doesn't exist yet is created empty at
 * the deployment block (SET NX), and the refresh backfills from there.
 *
 * Keys:
 *   ledger:v1:state                  chain-read entries (rewards, prizes, purchases) and the checkpoint
 *   ledger:v1:lock                   refresh mutex
 *   ledger:v1:referrals              block:logIndex -> referral payout entry (HSETNX: once per log)
 *   ledger:v1:referral-tx            payout tx hash -> the result of checking it
 *   ledger:v1:withdrawals            block:logIndex -> checked Send G$ entry (HSETNX: once per log)
 *   ledger:v1:withdrawals:pending    tx hash -> a recorded send not yet confirmed on Celo
 */
import { getClient } from "../stats/store";
import { GENESIS_BLOCK } from "./config";
import { LEDGER_VERSION, emptyLedger, type LedgerEntry, type LedgerState } from "./state";

export const LEDGER_KEY = "ledger:v1:state";
export const LEDGER_LOCK = "ledger:v1:lock";
export const REFERRAL_ENTRIES = "ledger:v1:referrals";
export const REFERRAL_CHECKED = "ledger:v1:referral-tx";
export const WITHDRAWALS = "ledger:v1:withdrawals";
export const WITHDRAWALS_PENDING = "ledger:v1:withdrawals:pending";
/** Campaign and campus payouts matched to their transactions, keyed by block:logIndex. */
export const PAYOUT_ENTRIES = "ledger:v1:payouts";
/** Per payout id: how its transaction was last checked. */
export const PAYOUT_CHECKED = "ledger:v1:payout-tx";

export type Redis = NonNullable<Awaited<ReturnType<typeof getClient>>>;
export { getClient };

export type LedgerLoad =
  | { status: "ok"; state: LedgerState; raw: string }
  | { status: "missing" }
  | { status: "unavailable"; detail: string }
  | { status: "malformed"; detail: string }
  | { status: "unsupported_version"; detail: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Classifies a stored value (pure). */
export function parseLedger(raw: string): Extract<LedgerLoad, { status: "ok" | "malformed" | "unsupported_version" }> {
  let v: unknown;
  try { v = JSON.parse(raw); } catch (e) { return { status: "malformed", detail: `not JSON (${(e as Error).message})` }; }
  if (!isObj(v)) return { status: "malformed", detail: "not an object" };
  if (v.version !== LEDGER_VERSION) return { status: "unsupported_version", detail: `stored version ${JSON.stringify(v.version)}, this code reads ${LEDGER_VERSION}` };
  if (v.genesisBlock !== GENESIS_BLOCK) return { status: "malformed", detail: "wrong genesisBlock" };
  if (!Number.isInteger(v.checkpointBlock) || (v.checkpointBlock as number) < GENESIS_BLOCK - 1) return { status: "malformed", detail: "bad checkpointBlock" };
  if (typeof v.updatedAt !== "string" || !isObj(v.entries)) return { status: "malformed", detail: "bad updatedAt or entries" };
  return { status: "ok", state: v as unknown as LedgerState, raw };
}

export async function loadLedger(client: Redis | null): Promise<LedgerLoad> {
  if (!client) return { status: "unavailable", detail: "not connected" };
  let raw: string | null;
  try { raw = await client.get(LEDGER_KEY); } catch (e) { return { status: "unavailable", detail: (e as Error).message }; }
  if (raw === null) return { status: "missing" };
  const parsed = parseLedger(raw);
  if (parsed.status !== "ok") console.error(`[ledger] stored ledger is ${parsed.status}: ${parsed.detail}`);
  return parsed;
}

/** Creates an empty ledger at the deployment block, only if the key doesn't exist. Then reads it back. */
export async function createLedgerIfMissing(client: Redis): Promise<LedgerLoad> {
  try {
    await client.set(LEDGER_KEY, JSON.stringify(emptyLedger()), { NX: true });
  } catch (e) {
    return { status: "unavailable", detail: (e as Error).message };
  }
  return loadLedger(client);
}

export type SaveResult = "saved" | "conflict" | "unavailable";

export async function saveLedger(client: Redis, state: LedgerState, expectedRaw: string): Promise<SaveResult> {
  try {
    if ((await client.get(LEDGER_KEY)) !== expectedRaw) {
      console.warn("[ledger] save skipped: the stored ledger changed since it was read");
      return "conflict";
    }
    await client.set(LEDGER_KEY, JSON.stringify(state));
    return "saved";
  } catch (e) {
    console.error("[ledger] save failed:", (e as Error).message);
    return "unavailable";
  }
}

export async function acquireLedgerLock(client: Redis, seconds: number): Promise<boolean> {
  try { return (await client.set(LEDGER_LOCK, String(Date.now()), { NX: true, EX: seconds })) === "OK"; } catch { return false; }
}
export async function releaseLedgerLock(client: Redis): Promise<void> {
  try { await client.del(LEDGER_LOCK); } catch { /* expires on its own */ }
}

/** Entries stored in a hash (referrals, withdrawals), skipping anything unreadable. */
export async function hashEntries(client: Redis, key: string): Promise<Array<[string, LedgerEntry]>> {
  const raw = await client.hGetAll(key);
  const out: Array<[string, LedgerEntry]> = [];
  for (const [k, v] of Object.entries(raw)) {
    try {
      const e = JSON.parse(v) as LedgerEntry;
      if (e && typeof e.player === "string" && typeof e.wei === "string" && Number.isInteger(e.block)) out.push([k, e]);
    } catch { /* skip */ }
  }
  return out;
}

/** Stores an entry under its block:logIndex key unless that key is already there. True if stored. */
export async function addHashEntry(client: Redis, key: string, field: string, entry: LedgerEntry): Promise<boolean> {
  return client.hSetNX(key, field, JSON.stringify(entry));
}

/** The referral, withdrawal and campaign payout entries, read together (the chain-read ones are in the state). */
export async function sideEntries(client: Redis): Promise<{
  referrals: Array<[string, LedgerEntry]>; withdrawals: Array<[string, LedgerEntry]>; payouts: Array<[string, LedgerEntry]>;
}> {
  const [referrals, withdrawals, payouts] = await Promise.all([
    hashEntries(client, REFERRAL_ENTRIES), hashEntries(client, WITHDRAWALS), hashEntries(client, PAYOUT_ENTRIES),
  ]);
  return { referrals, withdrawals, payouts };
}
