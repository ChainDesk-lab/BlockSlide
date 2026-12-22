/**
 * Campaign and campus payouts as ledger entries (server only).
 *
 * A payout counts when it is marked paid in the campaign payouts store and its transaction (the
 * payout's txHash) holds G$ Transfers to the payout's wallet. That is the same proof the admin page
 * checks before it marks a payout paid (lib/payoutVerify.checkBatchPayment), so one Safe batch that pays
 * several recipients is counted per recipient, each Transfer keyed by its block and log index. Campus
 * payouts are kind "campus"; feedback and X campaign payouts are kind "campaign". Neither is earned.
 *
 * Reading the transaction works as for referral payouts (./referrals.ts): the receipt is tried first,
 * then the transaction's block, and a payout is checked again until it is counted.
 */
import type { PublicClient } from "viem";
import { listCampaignPayouts } from "../campaignPayoutStore";
import type { CampaignPayout } from "../campaignPayouts";
import { GDOLLAR_ADDRESS, TOPICS, addressTopic } from "./config";
import { readPaymentTx, type PaymentTx } from "./referrals";
import { entryKey, type LedgerEntry, type PayoutKind } from "./state";
import { PAYOUT_CHECKED, PAYOUT_ENTRIES, addHashEntry, type Redis } from "./store";

export type PayoutCheck = "counted" | "failed" | "no_transfer" | "not_found";

/** Bumped when the matching changes, so a payout checked under an earlier rule is checked again. */
export const PAYOUT_MATCH_RULE = 1;

/** How long to wait before checking again a payout that isn't counted yet. */
const RETRY_MS = 10 * 60_000;

export const payoutKind = (p: Pick<CampaignPayout, "kind">): PayoutKind => (p.kind === "campus" ? "campus" : "campaign");

/** The ledger entries a paid payout's transaction proves (pure). Transfers to any other wallet are ignored. */
export function payoutEntries(tx: PaymentTx, p: Pick<CampaignPayout, "kind" | "payTo">):
  { result: Exclude<PayoutCheck, "not_found">; entries: Array<[string, LedgerEntry]> } {
  if (tx.status !== "success") return { result: "failed", entries: [] };
  const payTo = addressTopic(p.payTo);
  const hash = tx.transactionHash.toLowerCase();
  const wallet = p.payTo.toLowerCase();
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
      kind: payoutKind(p), player: wallet, wei: wei.toString(), block, tx: tx.transactionHash, to: wallet,
    }]);
  }
  return { result: entries.length ? "counted" : "no_transfer", entries };
}

interface CheckRecord { result: PayoutCheck; at: number; tx: string; entries?: number; rule?: number }

/**
 * Checks the paid campaign and campus payouts not counted yet, within `deadline`. A payout counted under
 * PAYOUT_MATCH_RULE is never read again; any other result is retried after RETRY_MS.
 */
export async function checkCampaignPayouts(redis: Redis, clients: PublicClient[], deadline: number, now = Date.now()): Promise<{ checked: number; added: number }> {
  const paid = (await listCampaignPayouts(redis)).filter((p) => p.status === "paid" && typeof p.txHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(p.txHash));
  const done = await redis.hGetAll(PAYOUT_CHECKED);
  let checked = 0, added = 0;
  for (const p of paid) {
    if (Date.now() > deadline) break;
    const txHash = (p.txHash as string).toLowerCase() as `0x${string}`;
    let prev: CheckRecord | null = null;
    try { prev = done[p.id] ? (JSON.parse(done[p.id]) as CheckRecord) : null; } catch { /* unreadable: check again */ }
    if (prev && prev.rule === PAYOUT_MATCH_RULE && prev.tx.toLowerCase() === txHash && (prev.result === "counted" || now - prev.at < RETRY_MS)) continue;
    const tx = await readPaymentTx(clients, txHash);
    const record: CheckRecord = { result: "not_found", at: now, tx: txHash, rule: PAYOUT_MATCH_RULE };
    if (tx) {
      const { result, entries } = payoutEntries(tx, p);
      for (const [key, entry] of entries) if (await addHashEntry(redis, PAYOUT_ENTRIES, key, entry)) added += 1;
      record.result = result;
      record.entries = entries.length;
    }
    await redis.hSet(PAYOUT_CHECKED, p.id, JSON.stringify(record));
    checked += 1;
  }
  return { checked, added };
}
