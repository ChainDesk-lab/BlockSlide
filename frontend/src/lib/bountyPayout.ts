/**
 * The Safe payout file for a bounty with categories (pure; the CLI is ops/make-bounty-payout.ts).
 *
 * Input: the admin export's JSON (/api/admin/bounty-export?id=…), saved after the team approved the final
 * lists, with an `approval` block added by hand: { approvedBy, approvedAt }. Prizes are the bounty's fixed
 * G$ amounts: the Top 5 from the prize table, and an equal share of each pool (rounded down to 0.01 G$).
 * Output: a Safe Transaction Builder batch of G$ transfer(wallet, amount) calls from the team Safe, one per
 * prize (a wallet that wins in two categories gets two transfers, so each line matches the approved list).
 * It refuses provisional lists, lists without an approval, team or unverified wallets, amounts that differ
 * from the prize table or the equal share, and any category paying more than its pool.
 */
import { encodeFunctionData, getAddress, isAddress, keccak256, parseAbi, toBytes, type Address, type Hex } from "viem";
import type { Bounty } from "../config/bounties";
import { isTeamWallet } from "../config/bounties";
import { equalShare } from "./bountyActivity";
import { prizePoolG } from "./bountyEligibility";
import type { ExportRow } from "./bountyExport";
import { G_DOLLAR_ADDRESS } from "./constants";
import { PRIZE_WALLET } from "../config/prizePayouts";

export const CELO_CHAIN_ID = 42220;
/** The team Safe (2 of 3), which holds and pays the prizes. */
export const TEAM_SAFE: Address = getAddress(PRIZE_WALLET);
export const G_DOLLAR: Address = getAddress(G_DOLLAR_ADDRESS);
const ERC20 = parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]);

export interface ApprovedExport {
  bountyId: string;
  final: boolean;
  toBlock: string | null;
  rows: ExportRow[];
  approval?: { approvedBy?: string; approvedAt?: string };
}

export interface PayoutLine { category: ExportRow["category"]; place: number | null; wallet: Address; username: string | null; g: number; gWei: bigint }

/** A G$ amount with at most two decimals, in wei (18 decimals), exactly. */
export function gWei(g: number): bigint {
  const hundredths = Math.round(g * 100);
  if (!Number.isSafeInteger(hundredths) || hundredths < 0 || Math.abs(g * 100 - hundredths) > 1e-6) throw new Error(`not a G$ amount with at most 2 decimals: ${g}`);
  return BigInt(hundredths) * 10n ** 16n;
}

export function payoutLines(bounty: Bounty, file: ApprovedExport): { lines: PayoutLine[]; totalG: number; totalGWei: bigint } {
  const a = file.approval;
  if (file.bountyId !== bounty.id) throw new Error(`the file is for ${file.bountyId}, not ${bounty.id}`);
  if (file.final !== true) throw new Error("the lists are provisional (final is not true): export again after the bounty has ended and every check is complete");
  if (!a?.approvedBy?.trim()) throw new Error("approval.approvedBy is missing: the final lists must be approved before a payout file is made");
  if (!a.approvedAt || Number.isNaN(Date.parse(a.approvedAt))) throw new Error("approval.approvedAt is missing or not a date");
  if (Date.parse(a.approvedAt) < Date.parse(bounty.endTime)) throw new Error("approval.approvedAt is before the bounty ended");

  const cat = bounty.categories;
  const table = bounty.prizeTable ?? [];
  if (table.some((p) => p.g === undefined)) throw new Error(`${bounty.id} has no fixed G$ prize table`);
  const pools: Record<string, number> = {
    top5: prizePoolG(table),
    shoppers: cat?.shoppers?.poolG ?? 0,
    daily_players: cat?.dailyPlayers?.poolG ?? 0,
  };
  const counts: Record<string, number> = { top5: 0, shoppers: 0, daily_players: 0 };
  for (const r of file.rows) if (r.category in counts && r.prizeG !== null) counts[r.category]++;

  const used: Record<string, bigint> = { top5: 0n, shoppers: 0n, daily_players: 0n };
  const lines: PayoutLine[] = [];
  for (const r of file.rows) {
    if (r.category === "daily_top3") continue; // recognition only
    if (!(r.category in pools)) throw new Error(`unknown category ${r.category}`);
    if (r.prizeG === null || !(r.prizeG > 0)) continue;
    if (!isAddress(r.wallet)) throw new Error(`not an address: ${r.wallet}`);
    if (isTeamWallet(r.wallet)) throw new Error(`${r.wallet} is a team wallet and can't be paid a prize`);
    if (r.verifiedAtEnd !== true) throw new Error(`${r.wallet} (${r.category}) isn't marked GoodDollar verified at the end`);
    const expected = r.category === "top5"
      ? table.find((p) => p.place === r.place)?.g
      : equalShare(pools[r.category], counts[r.category]);
    if (expected !== r.prizeG) {
      throw new Error(r.category === "top5"
        ? `Top 5 place ${r.place}: ${r.prizeG} G$ doesn't match the prize table (${expected} G$)`
        : `${r.category}: ${r.prizeG} G$ isn't the equal share of ${pools[r.category]} G$ among ${counts[r.category]} (${expected} G$)`);
    }
    const wei = gWei(r.prizeG);
    used[r.category] += wei;
    lines.push({ category: r.category, place: r.place, wallet: getAddress(r.wallet), username: r.username, g: r.prizeG, gWei: wei });
  }
  for (const k of Object.keys(pools)) {
    if (used[k] > gWei(pools[k])) throw new Error(`${k} pays more than its ${pools[k]} G$ pool`);
  }
  const top5 = lines.filter((l) => l.category === "top5").map((l) => l.wallet.toLowerCase());
  if (new Set(top5).size !== top5.length) throw new Error("a wallet holds two Top 5 places");
  const totalGWei = lines.reduce((sum, l) => sum + l.gWei, 0n);
  const totalPool = Object.values(pools).reduce((sum, x) => sum + x, 0);
  if (totalGWei > gWei(totalPool)) throw new Error(`the batch pays more than the ${totalPool} G$ prize pool`);
  return { lines, totalG: Number(totalGWei / 10n ** 16n) / 100, totalGWei };
}

// ── Safe Transaction Builder batch (same format and checksum as scripts/release/ubiGoLive.ts) ──

export interface BatchFile {
  version: string;
  chainId: string;
  createdAt: number;
  meta: { name: string; description: string; txBuilderVersion: string; createdFromSafeAddress: string; createdFromOwnerAddress: string; checksum?: string };
  transactions: { to: string; value: string; data: string; contractMethod: null; contractInputsValues: null }[];
}

/** The Transaction Builder's checksum: keccak256 of a key-sorted serialization with meta.name set to null. */
export function batchChecksum(batch: BatchFile): Hex {
  const replacer = (_: string, v: unknown) => (v === undefined ? null : v);
  const ser = (j: unknown): string => {
    if (Array.isArray(j)) return "[" + j.map(ser).join(",") + "]";
    if (typeof j === "object" && j !== null) {
      const keys = Object.keys(j).sort();
      let acc = "{" + JSON.stringify(keys, replacer);
      for (const k of keys) acc += ser((j as Record<string, unknown>)[k]) + ",";
      return acc + "}";
    }
    return JSON.stringify(j, replacer);
  };
  const { checksum: _drop, ...meta } = batch.meta;
  return keccak256(toBytes(ser({ ...batch, meta: { ...meta, name: null } })));
}

export const transferData = (to: Address, amount: bigint): Hex => encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [to, amount] });

export function payoutBatch(bounty: Bounty, file: ApprovedExport, lines: PayoutLine[], createdAt = Date.now()): BatchFile {
  const a = file.approval!;
  const batch: BatchFile = {
    version: "1.0",
    chainId: String(CELO_CHAIN_ID),
    createdAt,
    meta: {
      name: `BlockSlide ${bounty.title}: prizes`,
      description: `${lines.length} G$ transfers (fixed prizes) from the team Safe for ${bounty.id} (lists to block ${file.toBlock}), approved by ${a.approvedBy} at ${a.approvedAt}.`,
      txBuilderVersion: "1.19.0",
      createdFromSafeAddress: TEAM_SAFE,
      createdFromOwnerAddress: "",
    },
    transactions: lines.map((l) => ({ to: G_DOLLAR, value: "0", data: transferData(l.wallet, l.gWei), contractMethod: null, contractInputsValues: null })),
  };
  batch.meta.checksum = batchChecksum(batch);
  return batch;
}
