/**
 * Withdrawals: G$ a player sent out with Send G$ in the app (server only).
 *
 * The app reports each send it made (transaction hash, sender, recipient, amount) right after the
 * wallet returns the hash. The server counts it only after checking on Celo that:
 *   - the transaction succeeded and was sent by the player;
 *   - it holds a G$ Transfer from the player to the recipient for exactly the amount;
 *   - it was mined no earlier than MAX_AGE before the app reported it, so an old transfer, or one
 *     made outside the app long ago, can't be added later.
 * A send not mined yet is kept as pending and checked again by the refresh; it is dropped if it
 * still isn't on Celo after PENDING_TTL.
 *
 * Limitation: the server can't prove the app made a transaction, only that it is a recent, matching
 * G$ transfer reported through the app's endpoint. A player who reports a transfer they made from
 * another wallet app within the hour would have it counted.
 */
import { getAddress, isAddress, type PublicClient, type Transaction, type TransactionReceipt } from "viem";
import { GDOLLAR_ADDRESS, TOPICS, addressTopic } from "./config";
import { entryKey, type LedgerEntry } from "./state";
import { WITHDRAWALS, WITHDRAWALS_PENDING, addHashEntry, type Redis } from "./store";

/** A send must be reported within this long of being mined. */
export const MAX_AGE_S = 60 * 60;
/** A pending send not found on Celo after this long is dropped. */
export const PENDING_TTL_MS = 24 * 60 * 60_000;
/** Refuse new pending records beyond this many (they cost nothing to post). */
export const PENDING_MAX = 500;

export interface WithdrawalClaim { txHash: `0x${string}`; from: string; to: string; amountWei: bigint }

/** Validates a POST body; returns the claim or a reason. */
export function parseClaim(body: unknown): WithdrawalClaim | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(b.txHash)) return "txHash must be a 0x transaction hash";
  if (typeof b.from !== "string" || !isAddress(b.from, { strict: false })) return "from must be a wallet address";
  if (typeof b.to !== "string" || !isAddress(b.to, { strict: false })) return "to must be a wallet address";
  if (typeof b.amountWei !== "string" || !/^[1-9]\d{0,40}$/.test(b.amountWei)) return "amountWei must be a positive whole number of wei, as a string";
  return { txHash: b.txHash.toLowerCase() as `0x${string}`, from: getAddress(b.from).toLowerCase(), to: getAddress(b.to).toLowerCase(), amountWei: BigInt(b.amountWei) };
}

export type MatchResult =
  | { ok: true; key: string; entry: LedgerEntry }
  | { ok: false; reason: "failed" | "not_sender" | "no_matching_transfer" | "too_old" };

/** Checks a mined transaction against a claim (pure). `reportedAt` is in seconds. */
export function matchWithdrawal(
  claim: WithdrawalClaim,
  receipt: Pick<TransactionReceipt, "status" | "logs" | "blockNumber" | "transactionHash">,
  tx: Pick<Transaction, "from">,
  blockTime: number,
  reportedAt: number,
): MatchResult {
  if (receipt.status !== "success") return { ok: false, reason: "failed" };
  if (tx.from.toLowerCase() !== claim.from) return { ok: false, reason: "not_sender" };
  const from = addressTopic(claim.from), to = addressTopic(claim.to);
  const log = receipt.logs.find((l) =>
    l.address.toLowerCase() === GDOLLAR_ADDRESS.toLowerCase() &&
    l.topics[0]?.toLowerCase() === TOPICS.transfer && l.topics[1]?.toLowerCase() === from && l.topics[2]?.toLowerCase() === to &&
    BigInt(l.data) === claim.amountWei && l.logIndex !== null);
  if (!log) return { ok: false, reason: "no_matching_transfer" };
  if (blockTime < reportedAt - MAX_AGE_S) return { ok: false, reason: "too_old" };
  const block = Number(receipt.blockNumber);
  return {
    ok: true,
    key: entryKey(block, Number(log.logIndex)),
    entry: { kind: "withdrawn", player: claim.from, wei: claim.amountWei.toString(), block, tx: receipt.transactionHash, to: claim.to },
  };
}

export type RecordResult =
  | { status: "counted" | "already_counted"; key: string }
  | { status: "pending" }
  | { status: "rejected"; reason: Extract<MatchResult, { ok: false }>["reason"] | "too_many_pending" };

interface Pending { from: string; to: string; amountWei: string; at: number }

async function readTx(clients: PublicClient[], hash: `0x${string}`) {
  for (const c of clients) {
    try {
      const receipt = await c.getTransactionReceipt({ hash });
      const [tx, block] = await Promise.all([c.getTransaction({ hash }), c.getBlock({ blockNumber: receipt.blockNumber })]);
      return { receipt, tx, blockTime: Number(block.timestamp) };
    } catch (e) {
      if (/could not be found|not found/i.test((e as Error).message)) return null; // not mined (yet)
      // any other error: try the next RPC
    }
  }
  throw new Error("no RPC could read the transaction");
}

/** Checks a claim and stores it as counted, pending, or nothing. `now` in ms. */
export async function recordWithdrawal(redis: Redis, clients: PublicClient[], claim: WithdrawalClaim, now = Date.now(), reportedAtMs = now): Promise<RecordResult> {
  const found = await readTx(clients, claim.txHash);
  if (!found) {
    const existing = await redis.hGet(WITHDRAWALS_PENDING, claim.txHash);
    if (!existing) {
      if ((await redis.hLen(WITHDRAWALS_PENDING)) >= PENDING_MAX) return { status: "rejected", reason: "too_many_pending" };
      const p: Pending = { from: claim.from, to: claim.to, amountWei: claim.amountWei.toString(), at: reportedAtMs };
      await redis.hSetNX(WITHDRAWALS_PENDING, claim.txHash, JSON.stringify(p));
    }
    return { status: "pending" };
  }
  const m = matchWithdrawal(claim, found.receipt, found.tx, found.blockTime, Math.floor(reportedAtMs / 1000));
  await redis.hDel(WITHDRAWALS_PENDING, claim.txHash);
  if (!m.ok) return { status: "rejected", reason: m.reason };
  const stored = await addHashEntry(redis, WITHDRAWALS, m.key, m.entry);
  return { status: stored ? "counted" : "already_counted", key: m.key };
}

/** Re-checks pending sends (oldest first) within `deadline`; drops ones still missing after PENDING_TTL. */
export async function recheckPending(redis: Redis, clients: PublicClient[], deadline: number, now = Date.now()): Promise<{ checked: number; counted: number; dropped: number }> {
  const all = Object.entries(await redis.hGetAll(WITHDRAWALS_PENDING));
  let checked = 0, counted = 0, dropped = 0;
  for (const [hash, raw] of all) {
    if (Date.now() > deadline) break;
    let p: Pending;
    try { p = JSON.parse(raw) as Pending; } catch { await redis.hDel(WITHDRAWALS_PENDING, hash); dropped += 1; continue; }
    const claim: WithdrawalClaim = { txHash: hash as `0x${string}`, from: p.from, to: p.to, amountWei: BigInt(p.amountWei) };
    const r = await recordWithdrawal(redis, clients, claim, now, p.at).catch(() => null);
    checked += 1;
    if (r?.status === "counted") counted += 1;
    if (r?.status === "pending" && now - p.at > PENDING_TTL_MS) { await redis.hDel(WITHDRAWALS_PENDING, hash); dropped += 1; }
  }
  return { checked, counted, dropped };
}
