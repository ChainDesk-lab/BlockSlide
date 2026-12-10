/**
 * Challenge records in Redis. Every value written here was checked on Celo first (challengeChain.ts);
 * Redis only indexes them. Keys (docs/design/CHALLENGES.md, "Storage"):
 *   challenges:v1:c:<id>          JSON ChallengeRecord
 *   challenges:v1:by:<wallet>     sorted set of ids by creation time (challenger and opponent)
 *   challenges:v1:sig:<hash>      id created by that signature (15 min): a replay gets the same one
 *   challenges:v1:rate:<wallet>   creations in the current 24 h window
 *   challenges:v1:lock:<id>       per-challenge lock while accepting or recording a result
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

/** Stores a new challenge and lists it on the challenger's profile. */
export async function saveNewChallenge(client: Redis, c: ChallengeRecord): Promise<void> {
  await client.set(recordKey(c.id), JSON.stringify(c), { EX: RECORD_TTL_S });
  await index(client, c.challenger, c);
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

/** Runs `fn` holding the challenge's lock; "busy" when another request holds it. */
export async function withChallengeLock<T>(client: Redis, id: string, fn: () => Promise<T>): Promise<T | "busy"> {
  const key = `${P}:lock:${id}`;
  const token = `${Date.now()}:${Math.random().toString(36).slice(2)}`;
  if (!(await client.set(key, token, { NX: true, PX: LOCK_MS }))) return "busy";
  try {
    return await fn();
  } finally {
    if ((await client.get(key).catch(() => null)) === token) await client.del(key).catch(() => {});
  }
}
