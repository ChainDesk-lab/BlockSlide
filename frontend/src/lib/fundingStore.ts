/**
 * Reads for the funding check (lib/funding.ts): who sent CELO to a wallet, and what a sender is,
 * from Blockscout's v2 API, cached in Redis so a page reload doesn't repeat them.
 *
 * Everything here is best effort inside a deadline: a wallet or sender that can't be read in time
 * comes back null and is reported as "couldn't check", never as "clean". Blockscout answers 429
 * when asked too fast, so requests run a few at a time and back off.
 */
import { getRedis } from "../../app/api/_lib/redis";
import { summarizeSenders, CELO_TOKEN_ADDRESS, type AddressInfo, type WalletFunding } from "./funding";

type Redis = NonNullable<Awaited<ReturnType<typeof getRedis>>>;

const API = (process.env.BLOCKSCOUT_API_URL || "https://celo.blockscout.com/api/v2").replace(/\/+$/, "");
/** Senders change rarely; a few hours keeps a review session fast without going stale. */
const SENDERS_TTL_S = 6 * 3600;
const INFO_TTL_S = 7 * 86_400;
/** At most this many 50-item pages per list; a longer history is marked incomplete. */
const MAX_PAGES = 8;
/** Wallets read at once (each reads three lists in parallel); Blockscout answers 429 to bursts. */
const CONCURRENCY = 2;
const sendersKey = (a: string) => `funding:v1:senders:${a}`;
const infoKey = (a: string) => `funding:v1:info:${a}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET a Blockscout JSON document, retrying 429 and 5xx with backoff until `deadline`. null if it never succeeds. */
async function getJson(path: string, deadline: number): Promise<Record<string, unknown> | null> {
  for (let attempt = 0; Date.now() < deadline; attempt++) {
    try {
      // no-store: Next caches fetch by default, and these answers must be current.
      const res = await fetch(`${API}${path}`, { cache: "no-store", signal: AbortSignal.timeout(Math.max(1_000, Math.min(15_000, deadline - Date.now()))) });
      if (res.ok) return (await res.json()) as Record<string, unknown>;
      if (res.status !== 429 && res.status < 500) return null;
    } catch { /* network error or timeout: retry while there's time */ }
    await sleep(Math.min(500 * 2 ** attempt, 4_000, Math.max(0, deadline - Date.now())));
  }
  return null;
}

type Item = Record<string, unknown> & { from?: { hash?: string }; to?: { hash?: string } };

/** Every item of a paged Blockscout list, up to MAX_PAGES. null if a page couldn't be read. */
async function allPages(path: string, deadline: number): Promise<{ items: Item[]; complete: boolean } | null> {
  const items: Item[] = [];
  let params: Record<string, unknown> | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const qs = params ? sep + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString() : "";
    const j = await getJson(path + qs, deadline);
    if (!j) return null;
    items.push(...((j.items as Item[] | undefined) ?? []));
    params = (j.next_page_params as Record<string, unknown> | null) ?? null;
    if (!params) return { items, complete: true };
  }
  return { items, complete: false };
}

const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");
const big = (v: unknown) => { try { return BigInt(String(v ?? "0")); } catch { return 0n; } };

/** Who sent CELO to `address`: native transfers, internal transfers and CELO token transfers. */
export async function readFunding(address: string, deadline: number): Promise<WalletFunding | null> {
  const a = address.toLowerCase();
  const [txs, internal, tokens] = await Promise.all([
    allPages(`/addresses/${a}/transactions?filter=to`, deadline),
    allPages(`/addresses/${a}/internal-transactions?filter=to`, deadline),
    allPages(`/addresses/${a}/token-transfers?type=ERC-20&filter=to&token=${CELO_TOKEN_ADDRESS}`, deadline),
  ]);
  if (!txs || !internal || !tokens) return null;
  const moves: Array<{ hash: string; from: string; wei: bigint; at: string }> = [];
  for (const t of txs.items) {
    if (lower(t.to?.hash) === a && t.status === "ok") moves.push({ hash: String(t.hash), from: lower(t.from?.hash), wei: big(t.value), at: String(t.timestamp) });
  }
  for (const t of internal.items) {
    if (lower(t.to?.hash) === a && t.success !== false) moves.push({ hash: String(t.transaction_hash), from: lower(t.from?.hash), wei: big(t.value), at: String(t.timestamp) });
  }
  for (const t of tokens.items) {
    const total = t.total as { value?: unknown } | undefined;
    if (lower(t.to?.hash) === a) moves.push({ hash: String(t.transaction_hash ?? t.tx_hash), from: lower(t.from?.hash), wei: big(total?.value), at: String(t.timestamp) });
  }
  return { address: a, senders: summarizeSenders(a, moves), complete: txs.complete && internal.complete && tokens.complete };
}

/** What Blockscout says about `address`: contract or wallet, its name, and how busy it is. */
export async function readAddressInfo(address: string, deadline: number): Promise<AddressInfo | null> {
  const a = address.toLowerCase();
  const [info, counters] = await Promise.all([getJson(`/addresses/${a}`, deadline), getJson(`/addresses/${a}/counters`, deadline)]);
  if (!info) return null;
  const impl = (info.implementations as Array<{ name?: string | null }> | undefined) ?? [];
  const num = (v: unknown) => (v === undefined || v === null || Number.isNaN(Number(v)) ? null : Number(v));
  return {
    isContract: info.is_contract === true,
    delegated: info.proxy_type === "eip7702" || impl.some((i) => /7702|DeleGator/i.test(i.name ?? "")),
    name: (info.name as string | null) ?? impl.find((i) => i.name)?.name ?? null,
    txCount: num(counters?.transactions_count),
    transferCount: num(counters?.token_transfers_count),
  };
}

/** Runs `fn` over `items`, CONCURRENCY at a time. */
async function pool<T, R>(items: T[], fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

async function cached<T>(client: Redis, key: string, ttl: number, deadline: number, read: () => Promise<T | null>): Promise<T | null> {
  const hit = await client.get(key).catch(() => null);
  if (hit) { try { return JSON.parse(hit) as T; } catch { /* re-read below */ } }
  if (Date.now() >= deadline) return null;
  const fresh = await read();
  if (fresh !== null) await client.set(key, JSON.stringify(fresh), { EX: ttl }).catch(() => {});
  return fresh;
}

/** CELO senders of each address (cached), null for any that couldn't be read before `deadline`. */
export async function fundingOf(client: Redis, addresses: string[], deadline: number): Promise<Record<string, WalletFunding | null>> {
  const list = [...new Set(addresses.map((a) => a.toLowerCase()))];
  const results = await pool(list, (a) => cached(client, sendersKey(a), SENDERS_TTL_S, deadline, () => readFunding(a, deadline)));
  return Object.fromEntries(list.map((a, i) => [a, results[i]]));
}

/** Blockscout's view of each address (cached), null for any that couldn't be read before `deadline`. */
export async function addressInfoOf(client: Redis, addresses: string[], deadline: number): Promise<Record<string, AddressInfo | null>> {
  const list = [...new Set(addresses.map((a) => a.toLowerCase()))];
  const results = await pool(list, (a) => cached(client, infoKey(a), INFO_TTL_S, deadline, () => readAddressInfo(a, deadline)));
  return Object.fromEntries(list.map((a, i) => [a, results[i]]));
}
