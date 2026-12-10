/**
 * The Safe payout file for a bounty with categories (pure; the CLI is ops/make-bounty-payout.ts).
 *
 * Input: the admin export's JSON (/api/admin/bounty-export?id=…), saved after the team approved the final
 * lists, with an `approval` block added by hand: { approvedBy, approvedAt, usdPerG, priceSource }. usdPerG
 * is the CoinMarketCap G$ price in dollars on payout day. Output: a Safe Transaction Builder batch of G$
 * transfer(wallet, amount) calls from the team Safe, one per prize (a wallet that wins in two categories
 * gets two transfers, so each line matches the approved list). It refuses provisional lists, lists without
 * an approval, team wallets, unknown categories and any total above the configured pools.
 */
import { encodeFunctionData, getAddress, isAddress, keccak256, parseAbi, toBytes, type Address, type Hex } from "viem";
import type { Bounty } from "../config/bounties";
import { isTeamWallet } from "../config/bounties";
import { prizePoolUsd } from "./bountyEligibility";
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
  approval?: { approvedBy?: string; approvedAt?: string; usdPerG?: number; priceSource?: string };
}

export interface PayoutLine { category: ExportRow["category"]; place: number | null; wallet: Address; username: string | null; usd: number; gWei: bigint }

/** G$ (18 decimals) worth `usd` at `usdPerG` dollars per G$, rounded down to the wei. Exact integer math on cents and a 1e-12 price grid. */
export function gWeiForUsd(usd: number, usdPerG: number): bigint {
  const cents = BigInt(Math.round(usd * 100));
  const price = BigInt(Math.round(usdPerG * 1e12)); // dollars per G$, × 1e12
  if (price <= 0n) throw new Error("bad price");
  return (cents * 10n ** 16n * 10n ** 12n) / price; // (cents/100 × 1e18) / (price/1e12)
}

export function payoutLines(bounty: Bounty, file: ApprovedExport): { lines: PayoutLine[]; totalUsd: number; totalGWei: bigint } {
  const a = file.approval;
  if (file.bountyId !== bounty.id) throw new Error(`the file is for ${file.bountyId}, not ${bounty.id}`);
  if (file.final !== true) throw new Error("the lists are provisional (final is not true): export again after the bounty has ended and every check is complete");
  if (!a?.approvedBy?.trim()) throw new Error("approval.approvedBy is missing: the final lists must be approved before a payout file is made");
  if (!a.approvedAt || Number.isNaN(Date.parse(a.approvedAt))) throw new Error("approval.approvedAt is missing or not a date");
  if (Date.parse(a.approvedAt) < Date.parse(bounty.endTime)) throw new Error("approval.approvedAt is before the bounty ended");
  const price = a.usdPerG;
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || price > 1) throw new Error("approval.usdPerG must be the G$ price in dollars (a number between 0 and 1)");
  if (!a.priceSource?.trim()) throw new Error("approval.priceSource is missing (e.g. 'CoinMarketCap, 16 Dec 2026 14:00 WAT')");

  const cat = bounty.categories;
  const pools: Record<string, number> = {
    top5: prizePoolUsd(bounty.prizeTable ?? []),
    shoppers: cat?.shoppers?.poolUsd ?? 0,
    daily_players: cat?.dailyPlayers?.poolUsd ?? 0,
  };
  const used: Record<string, number> = { top5: 0, shoppers: 0, daily_players: 0 };
  const lines: PayoutLine[] = [];
  for (const r of file.rows) {
    if (r.category === "daily_top3") continue; // recognition only
    if (!(r.category in pools)) throw new Error(`unknown category ${r.category}`);
    if (r.prizeUsd === null || !(r.prizeUsd > 0)) continue;
    if (!isAddress(r.wallet)) throw new Error(`not an address: ${r.wallet}`);
    if (isTeamWallet(r.wallet)) throw new Error(`${r.wallet} is a team wallet and can't be paid a prize`);
    if (r.verifiedAtEnd !== true) throw new Error(`${r.wallet} (${r.category}) isn't marked GoodDollar verified at the end`);
    if (r.category === "top5") {
      const expected = bounty.prizeTable?.find((p) => p.place === r.place)?.usd;
      if (expected !== r.prizeUsd) throw new Error(`Top 5 place ${r.place}: $${r.prizeUsd} doesn't match the prize table ($${expected})`);
    }
    used[r.category] += r.prizeUsd;
    lines.push({ category: r.category, place: r.place, wallet: getAddress(r.wallet), username: r.username, usd: r.prizeUsd, gWei: gWeiForUsd(r.prizeUsd, price) });
  }
  for (const k of Object.keys(pools)) {
    if (used[k] > pools[k] + 1e-9) throw new Error(`${k} pays $${used[k].toFixed(2)}, more than its $${pools[k]} pool`);
  }
  const top5 = lines.filter((l) => l.category === "top5").map((l) => l.wallet.toLowerCase());
  if (new Set(top5).size !== top5.length) throw new Error("a wallet holds two Top 5 places");
  const totalUsd = Math.round(lines.reduce((s, l) => s + l.usd, 0) * 100) / 100;
  const totalPool = Object.values(pools).reduce((s, x) => s + x, 0);
  if (totalUsd > totalPool + 1e-9) throw new Error(`total $${totalUsd} is more than the $${totalPool} prize pool`);
  return { lines, totalUsd, totalGWei: lines.reduce((s, l) => s + l.gWei, 0n) };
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
      description: `${lines.length} G$ transfers from the team Safe for ${bounty.id} (lists to block ${file.toBlock}), approved by ${a.approvedBy} at ${a.approvedAt}. Rate: 1 G$ = $${a.usdPerG} (${a.priceSource}).`,
      txBuilderVersion: "1.19.0",
      createdFromSafeAddress: TEAM_SAFE,
      createdFromOwnerAddress: "",
    },
    transactions: lines.map((l) => ({ to: G_DOLLAR, value: "0", data: transferData(l.wallet, l.gWei), contractMethod: null, contractInputsValues: null })),
  };
  batch.meta.checksum = batchChecksum(batch);
  return batch;
}
