/**
 * Referral payouts as ledger entries (server only).
 *
 * A payout counts when its request is marked Paid in the admin payouts store and its payment
 * transaction (the request's txHash) holds G$ Transfers to the request's payout wallet. That is the
 * same proof the admin page checks before it lets a request be marked paid (lib/payoutVerify.ts), so
 * every request marked paid there is counted here, whichever wallet sent the G$. Each Transfer is an
 * entry credited to the inviter who made the request, keyed by its block and log index, so a log is
 * counted once however often the transaction is read.
 *
 * Public Celo RPCs often answer "receipt not found" for a transaction a few days old: on 8 Dec 2026
 * forno and dRPC returned the receipts of the three 3 Dec payouts in only 4–11 of 15 reads, while
 * the transaction itself and its block's logs came back every time. So the receipt is tried a few
 * times across the RPCs, then the transaction's block is read instead, and a request is checked
 * again until it is counted: a read that finds nothing is never taken as final.
 */
import type { PublicClient, TransactionReceipt } from "viem";
import { payoutRequests } from "../referralStore";
import type { PayoutRequest } from "../referrals";
import { GDOLLAR_ADDRESS, TOPICS, addressTopic } from "./config";
import { getLogs } from "./scan";
import { entryKey, type LedgerEntry } from "./state";
import { REFERRAL_CHECKED, REFERRAL_ENTRIES, addHashEntry, type Redis } from "./store";

export type ReferralCheck = "counted" | "failed" | "no_transfer" | "not_found";

/**
 * Bumped whenever the matching changes, so a request checked under an earlier rule is checked again.
 * 1: the Transfer had to come from an owner wallet, and "not from an owner wallet" was final.
 * 2: any Transfer to the payout wallet, as the admin page checks; only "counted" is final.
 */
export const MATCH_RULE = 2;

/** The parts of a payment transaction the match reads: a receipt, or the same rebuilt from its block. */
export type PaymentTx = Pick<TransactionReceipt, "status" | "logs" | "blockNumber" | "transactionHash">;

/** The ledger entries a paid request's transaction proves (pure). */
export function referralEntries(tx: PaymentTx, req: Pick<PayoutRequest, "inviter" | "payTo">):
  { result: Exclude<ReferralCheck, "not_found">; entries: Array<[string, LedgerEntry]> } {
  if (tx.status !== "success") return { result: "failed", entries: [] };
  const payTo = addressTopic(req.payTo);
  const hash = tx.transactionHash.toLowerCase();
  const entries: Array<[string, LedgerEntry]> = [];
  for (const log of tx.logs) {
    if (log.address.toLowerCase() !== GDOLLAR_ADDRESS.toLowerCase()) continue;
    if (log.transactionHash && log.transactionHash.toLowerCase() !== hash) continue;
    const [t0, , to] = log.topics.map((t) => t?.toLowerCase());
    if (t0 !== TOPICS.transfer || to !== payTo) continue;
    const wei = BigInt(log.data);
    if (wei <= 0n || log.logIndex === null || log.logIndex === undefined) continue;
    const block = Number(tx.blockNumber);
    entries.push([entryKey(block, Number(log.logIndex)), {
      kind: "referral", player: req.inviter.toLowerCase(), wei: wei.toString(), block, tx: tx.transactionHash, to: req.payTo.toLowerCase(),
    }]);
  }
  return { result: entries.length ? "counted" : "no_transfer", entries };
}

const RECEIPT_ROUNDS = 3;
const LOG_REPEATS = 3;

/**
 * The payment transaction's status and logs, or null when no RPC could produce them this time.
 * The receipt first, a few rounds across the RPCs; failing that, the transaction's block number and
 * that block's G$ Transfer logs for this transaction (read LOG_REPEATS times and merged). A reverted
 * transaction leaves no logs, so finding its Transfer logs shows it succeeded.
 */
export async function readPaymentTx(clients: PublicClient[], hash: `0x${string}`): Promise<PaymentTx | null> {
  for (let round = 0; round < RECEIPT_ROUNDS; round++) {
    for (const c of clients) {
      try { return await c.getTransactionReceipt({ hash }); } catch { /* not on this node, or the RPC failed */ }
    }
  }
  let block: number | null = null;
  for (let i = 0; i < RECEIPT_ROUNDS * clients.length && block === null; i++) {
    try {
      const t = await clients[i % clients.length].getTransaction({ hash });
      if (t.blockNumber !== null && t.blockNumber !== undefined) block = Number(t.blockNumber);
    } catch { /* next RPC */ }
  }
  if (block === null) return null;
  const seen = new Map<number, TransactionReceipt["logs"][number]>();
  for (let rep = 0; rep < LOG_REPEATS; rep++) {
    try {
      const logs = await getLogs(clients[rep % clients.length], { address: GDOLLAR_ADDRESS, topics: [TOPICS.transfer] }, block, block);
      for (const l of logs) {
        if (l.removed || l.logIndex === null || l.transactionHash?.toLowerCase() !== hash.toLowerCase()) continue;
        const logIndex = Number(BigInt(l.logIndex));
        seen.set(logIndex, { ...l, logIndex, blockNumber: BigInt(block), transactionHash: hash } as unknown as TransactionReceipt["logs"][number]);
      }
    } catch { /* another repeat may answer */ }
  }
  if (!seen.size) return null;
  return { status: "success", logs: [...seen.values()], blockNumber: BigInt(block), transactionHash: hash };
}

interface CheckRecord { result: ReferralCheck; at: number; tx: string; entries?: number; rule?: number }

/** How long to wait before checking a request again that isn't counted yet. */
const RETRY_MS = 10 * 60_000;

/**
 * Checks the Paid requests not counted yet, within `deadline`. A request counted under the current
 * MATCH_RULE is never read again; any other result is retried after RETRY_MS, because the admin page
 * only marks a request paid once its transaction has sent G$ to the payout wallet.
 */
export async function checkReferralPayouts(redis: Redis, clients: PublicClient[], deadline: number, now = Date.now()): Promise<{ checked: number; added: number }> {
  const paid = (await payoutRequests(redis)).filter((r) => r.status === "paid" && typeof r.txHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(r.txHash));
  const done = await redis.hGetAll(REFERRAL_CHECKED);
  let checked = 0, added = 0;
  for (const req of paid) {
    if (Date.now() > deadline) break;
    const txHash = (req.txHash as string).toLowerCase() as `0x${string}`;
    let prev: CheckRecord | null = null;
    try { prev = done[req.id] ? (JSON.parse(done[req.id]) as CheckRecord) : null; } catch { /* unreadable: check again */ }
    if (prev && prev.rule === MATCH_RULE && prev.tx.toLowerCase() === txHash && (prev.result === "counted" || now - prev.at < RETRY_MS)) continue;
    const tx = await readPaymentTx(clients, txHash);
    const record: CheckRecord = { result: "not_found", at: now, tx: txHash, rule: MATCH_RULE };
    if (tx) {
      const { result, entries } = referralEntries(tx, req);
      for (const [key, entry] of entries) if (await addHashEntry(redis, REFERRAL_ENTRIES, key, entry)) added += 1;
      record.result = result;
      record.entries = entries.length;
    }
    await redis.hSet(REFERRAL_CHECKED, req.id, JSON.stringify(record));
    checked += 1;
  }
  return { checked, added };
}
