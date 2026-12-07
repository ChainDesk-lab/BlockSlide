/**
 * Referral payouts as ledger entries (server only).
 *
 * A payout counts when its request is marked Paid in the admin payouts store and its transaction
 * holds a G$ Transfer from an owner wallet (config/admins.ts OWNER_WALLETS) to the request's payout
 * wallet. The amount is the Transfer's own value; the entry is credited to the inviter who made the
 * request, keyed by the Transfer's block and log index, so a log is counted once even if two requests
 * name the same transaction.
 */
import type { PublicClient, TransactionReceipt } from "viem";
import { OWNER_WALLETS } from "../../config/admins";
import { payoutRequests } from "../referralStore";
import type { PayoutRequest } from "../referrals";
import { GDOLLAR_ADDRESS, TOPICS, addressTopic } from "./config";
import { entryKey, type LedgerEntry } from "./state";
import { REFERRAL_CHECKED, REFERRAL_ENTRIES, addHashEntry, type Redis } from "./store";

export type ReferralCheck = "counted" | "failed" | "no_owner_transfer" | "not_found";

/** The ledger entries a paid request's receipt proves (pure). */
export function referralEntries(receipt: Pick<TransactionReceipt, "status" | "logs" | "blockNumber" | "transactionHash">, req: Pick<PayoutRequest, "inviter" | "payTo">):
  { result: Exclude<ReferralCheck, "not_found">; entries: Array<[string, LedgerEntry]> } {
  if (receipt.status !== "success") return { result: "failed", entries: [] };
  const owners = new Set(OWNER_WALLETS.map(addressTopic));
  const payTo = addressTopic(req.payTo);
  const entries: Array<[string, LedgerEntry]> = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== GDOLLAR_ADDRESS.toLowerCase()) continue;
    const [t0, from, to] = log.topics.map((t) => t?.toLowerCase());
    if (t0 !== TOPICS.transfer || !from || !owners.has(from) || to !== payTo) continue;
    const wei = BigInt(log.data);
    if (wei <= 0n || log.logIndex === null) continue;
    const block = Number(receipt.blockNumber);
    entries.push([entryKey(block, Number(log.logIndex)), {
      kind: "referral", player: req.inviter.toLowerCase(), wei: wei.toString(), block, tx: receipt.transactionHash, to: req.payTo.toLowerCase(),
    }]);
  }
  return { result: entries.length ? "counted" : "no_owner_transfer", entries };
}

interface CheckRecord { result: ReferralCheck; at: number; tx: string; entries?: number }

/** How long to wait before re-reading a payout transaction that wasn't found. */
const RETRY_NOT_FOUND_MS = 10 * 60_000;

/**
 * Checks the Paid requests not checked yet (or not found last time), within `deadline`. Final
 * results (counted, failed, not from an owner wallet) are never re-read.
 */
export async function checkReferralPayouts(redis: Redis, clients: PublicClient[], deadline: number, now = Date.now()): Promise<{ checked: number; added: number }> {
  const paid = (await payoutRequests(redis)).filter((r) => r.status === "paid" && typeof r.txHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(r.txHash));
  const done = await redis.hGetAll(REFERRAL_CHECKED);
  let checked = 0, added = 0;
  for (const req of paid) {
    if (Date.now() > deadline) break;
    const prev = done[req.id] ? (JSON.parse(done[req.id]) as CheckRecord) : null;
    if (prev && prev.tx === req.txHash && (prev.result !== "not_found" || now - prev.at < RETRY_NOT_FOUND_MS)) continue;
    let receipt: TransactionReceipt | null = null;
    for (const c of clients) {
      try { receipt = await c.getTransactionReceipt({ hash: req.txHash as `0x${string}` }); break; } catch { /* next RPC */ }
    }
    const record: CheckRecord = { result: "not_found", at: now, tx: req.txHash as string };
    if (receipt) {
      const { result, entries } = referralEntries(receipt, req);
      for (const [key, entry] of entries) if (await addHashEntry(redis, REFERRAL_ENTRIES, key, entry)) added += 1;
      record.result = result;
      record.entries = entries.length;
    }
    await redis.hSet(REFERRAL_CHECKED, req.id, JSON.stringify(record));
    checked += 1;
  }
  return { checked, added };
}
