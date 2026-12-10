/**
 * Challenge records in Redis. Every value written here was checked on Celo first (challengeChain.ts);
 * Redis only indexes them. Keys (docs/design/CHALLENGES.md, "Storage"):
 *   challenges:v1:c:<id>          JSON ChallengeRecord
 *   challenges:v1:by:<wallet>     sorted set of ids by creation time (challenger and opponent)
 *   challenges:v1:sig:<hash>      id created by that signature (15 min): a replay gets the same one
 *   challenges:v1:rate:<wallet>   creations in the current 24 h window
 *   challenges:v1:lock:<id>       per-challenge lock while accepting or recording a result
 *   challenges:v1:rl:<name>:<n>   accept/result requests in fixed window n (per IP, per challenge)
 *   challenges:v1:watch           sorted set of challenge ids the scan still follows (challengeScan.ts)
 *   challenges:v1:scan:cursor     last block the scan has read through
 *   challenges:v1:scan:recent     set for a few seconds after a scan starts (at most one per interval)
 *   challenges:v1:scan:lock       held while a scan runs
 *   challenges:v1:tx:<hash>       a game transaction already decoded by the scan (3 days)
 */
import { keccak256, type Hex } from "viem";
import { getRedis } from "../../app/api/_lib/redis";
import { RATE_WINDOW_MS, parseRecord, type ChallengeRecord } from "./challenges";

type Redis = NonNullable<Awaited<ReturnType<typeof getRedis>>>;
export { getRedis as getChallengeRedis };

const P = "challenges:v1";
/** Records outlive any profile anyone will scroll to; this only bounds Redis growth. */
const RECORD_TTL_S = 400 * 24 * 60 * 60;
/** Ids kept per wallet index. */
const INDEX_KEEP = 100;
const SIG_TTL_S = 15 * 60;
const LOCK_MS = 30_000;

export const recordKey = (id: string) => `${P}:c:${id}`;
export const indexKey = (wallet: string) => `${P}:by:${wallet.toLowerCase()}`;

export async function getChallenge(client: Redis, id: string): Promise<ChallengeRecord | null> {
  return parseRecord(await client.get(recordKey(id)));
}

async function index(client: Redis, wallet: string, c: ChallengeRecord) {
  const key = indexKey(wallet);
  await client.zAdd(key, [{ score: c.createdAt, value: c.id }]);
  await client.zRemRangeByRank(key, 0, -(INDEX_KEEP + 1));
}

/** Stores a new challenge, lists it on the challenger's profile, and has the scan follow it. */
export async function saveNewChallenge(client: Redis, c: ChallengeRecord): Promise<void> {
  await client.set(recordKey(c.id), JSON.stringify(c), { EX: RECORD_TTL_S });
  await index(client, c.challenger, c);
  await client.zAdd(WATCH_KEY, [{ score: c.createdAt, value: c.id }]);
}

/** Stores an updated challenge; a newly set opponent gets it on their profile too. */
export async function saveChallenge(client: Redis, c: ChallengeRecord, newOpponent: boolean): Promise<void> {
  await client.set(recordKey(c.id), JSON.stringify(c), { EX: RECORD_TTL_S });
  if (newOpponent && c.opponent) await index(client, c.opponent, c);
}

/** A wallet's most recent challenges, newest first (as challenger or opponent). */
export async function listChallenges(client: Redis, wallet: string, limit: number): Promise<ChallengeRecord[]> {
  const ids = await client.zRange(indexKey(wallet), 0, limit - 1, { REV: true });
  if (ids.length === 0) return [];
  const raws = await client.mGet(ids.map(recordKey));
  return raws.map(parseRecord).filter((c): c is ChallengeRecord => c !== null);
}

/** Counts one creation for `wallet` and returns the count in the current window. */
export async function countCreation(client: Redis, wallet: string): Promise<number> {
  const key = `${P}:rate:${wallet.toLowerCase()}`;
  const n = await client.incr(key);
  if (n === 1) await client.pExpire(key, RATE_WINDOW_MS);
  return n;
}

/** The creations counted so far in the current window. */
export async function creationsSoFar(client: Redis, wallet: string): Promise<number> {
  return Number((await client.get(`${P}:rate:${wallet.toLowerCase()}`)) ?? 0);
}

/**
 * Claims `signature` for challenge `id`. Returns null when the claim is new, or the id already
 * created with this signature (a replay or a retried request).
 */
export async function claimSignature(client: Redis, signature: Hex, id: string): Promise<string | null> {
  const key = `${P}:sig:${keccak256(signature)}`;
  const set = await client.set(key, id, { NX: true, EX: SIG_TTL_S });
  return set ? null : await client.get(key);
}

/** Releases a signature claim, when creating the challenge failed after it. */
export async function releaseSignature(client: Redis, signature: Hex): Promise<void> {
  await client.del(`${P}:sig:${keccak256(signature)}`);
}

async function withLock<T>(client: Redis, key: string, ttlMs: number, fn: () => Promise<T>): Promise<T | "busy"> {
  const token = `${Date.now()}:${Math.random().toString(36).slice(2)}`;
  if (!(await client.set(key, token, { NX: true, PX: ttlMs }))) return "busy";
  try {
    return await fn();
  } finally {
    if ((await client.get(key).catch(() => null)) === token) await client.del(key).catch(() => {});
  }
}

/** Runs `fn` holding the challenge's lock; "busy" when another request holds it. */
export function withChallengeLock<T>(client: Redis, id: string, fn: () => Promise<T>): Promise<T | "busy"> {
  return withLock(client, `${P}:lock:${id}`, LOCK_MS, fn);
}

// ── rate limits ────────────────────────────────────────────────────────────────

/**
 * Counts one request against `name` in the current fixed window. `ok` is false once more than `limit`
 * requests fall in the window; `retryAfterMs` is then the time until the window ends.
 */
export async function hitLimit(client: Redis, name: string, limit: number, windowMs: number, now: number = Date.now()): Promise<{ ok: boolean; retryAfterMs: number }> {
  const window = Math.floor(now / windowMs);
  const key = `${P}:rl:${name}:${window}`;
  // Created with its expiry before the first count, so a counter can never outlive its window.
  await client.set(key, "0", { NX: true, PX: windowMs * 2 });
  const n = await client.incr(key);
  return { ok: n <= limit, retryAfterMs: (window + 1) * windowMs - now };
}

// ── the scan (challengeScan.ts) ──────────────────────────────────────────────────

const WATCH_KEY = `${P}:watch`;
const CURSOR_KEY = `${P}:scan:cursor`;
const TX_TTL_S = 3 * 24 * 60 * 60;
/** Most challenges one scan loads; ids are kept oldest first, so the oldest are followed first. */
const WATCH_MAX = 1_000;

/** The challenges the scan still follows (records; missing ones are dropped from the set). */
export async function watchedChallenges(client: Redis): Promise<ChallengeRecord[]> {
  const ids = await client.zRange(WATCH_KEY, 0, WATCH_MAX - 1);
  if (ids.length === 0) return [];
  const raws = await client.mGet(ids.map(recordKey));
  const gone = ids.filter((_, i) => parseRecord(raws[i]) === null);
  if (gone.length) await client.zRem(WATCH_KEY, gone);
  return raws.map(parseRecord).filter((c): c is ChallengeRecord => c !== null);
}

/** Stops following these challenges (their result is settled). */
export async function unwatchChallenges(client: Redis, ids: readonly string[]): Promise<void> {
  if (ids.length) await client.zRem(WATCH_KEY, [...ids]);
}

export async function getScanCursor(client: Redis): Promise<bigint | null> {
  const raw = await client.get(CURSOR_KEY);
  return raw && /^\d+$/.test(raw) ? BigInt(raw) : null;
}

export async function setScanCursor(client: Redis, block: bigint): Promise<void> {
  await client.set(CURSOR_KEY, block.toString());
}

/** True for at most one caller per `intervalMs`: the scan runs at most that often. */
export async function claimScanSlot(client: Redis, intervalMs: number): Promise<boolean> {
  if (intervalMs <= 0) return true;
  return !!(await client.set(`${P}:scan:recent`, "1", { NX: true, PX: intervalMs }));
}

/** Runs `fn` holding the scan lock; "busy" when a scan is already running. */
export function withScanLock<T>(client: Redis, ttlMs: number, fn: () => Promise<T>): Promise<T | "busy"> {
  return withLock(client, `${P}:scan:lock`, ttlMs, fn);
}

/** A game transaction the scan has already decoded: the game (JSON) or why it isn't one. */
export async function cachedGame(client: Redis, tx: string): Promise<string | null> {
  return client.get(`${P}:tx:${tx.toLowerCase()}`);
}

export async function cacheGame(client: Redis, tx: string, value: string): Promise<void> {
  await client.set(`${P}:tx:${tx.toLowerCase()}`, value, { EX: TX_TTL_S });
}
