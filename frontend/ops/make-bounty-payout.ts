/**
 * Writes the Safe Transaction Builder file that pays a bounty's prizes in G$, from the approved final lists.
 * It signs and sends nothing: a Safe signer imports the file in Safe{Wallet} → Apps → Transaction Builder,
 * checks every line against the approved list, and signs; the second signer confirms.
 *
 *   1. After the bounty ends, download the final lists as JSON from the admin page
 *      (/api/admin/bounty-export?id=bounty-5) and check "final": true.
 *   2. Once the team has approved them, add an "approval" block to the file:
 *        "approval": { "approvedBy": "<name>", "approvedAt": "2026-12-16T15:00:00Z",
 *                      "usdPerG": 0.0001234, "priceSource": "CoinMarketCap, 16 Dec 2026 15:00 WAT" }
 *      usdPerG is the G$ price in dollars on CoinMarketCap on payout day.
 *   3. cd frontend && npx vite-node ops/make-bounty-payout.ts <approved.json> [out.json]
 *
 * It refuses provisional lists, a missing approval or price, team wallets, unverified wallets, a Top 5 prize
 * that differs from the prize table, and any category paying more than its pool. With RPC reachable
 * (default https://forno.celo.org) it also checks the Safe holds enough G$ (read-only).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, formatUnits, http, parseAbi } from "viem";
import { celo } from "viem/chains";
import { bounties } from "../src/config/bounties";
import { G_DOLLAR, TEAM_SAFE, payoutBatch, payoutLines, type ApprovedExport } from "../src/lib/bountyPayout";

const [input, outArg] = process.argv.slice(2).filter((a) => a !== "--");
if (!input) {
  console.error("Usage: npx vite-node ops/make-bounty-payout.ts <approved-final-lists.json> [out.json]");
  process.exit(1);
}
const file = JSON.parse(readFileSync(input, "utf8")) as ApprovedExport;
const bounty = bounties.find((b) => b.id === file.bountyId);
if (!bounty) throw new Error(`unknown bounty ${file.bountyId}`);

const { lines, totalUsd, totalGWei } = payoutLines(bounty, file);
if (lines.length === 0) throw new Error("no prizes to pay in this file");
const batch = payoutBatch(bounty, file, lines);
const out = outArg ?? `${bounty.id}-payout-safe-batch.json`;
writeFileSync(out, JSON.stringify(batch, null, 2) + "\n");

const g = (wei: bigint) => Number(formatUnits(wei, 18)).toLocaleString("en-US", { maximumFractionDigits: 2 });
console.log(`\n${bounty.title} (${bounty.id}): ${lines.length} transfers, $${totalUsd.toFixed(2)} = ${g(totalGWei)} G$ at 1 G$ = $${file.approval?.usdPerG}`);
console.table(lines.map((l) => ({ category: l.category, place: l.place, username: l.username ?? "", wallet: l.wallet, usd: l.usd, "G$": g(l.gWei) })));

try {
  const pc = createPublicClient({ chain: celo, transport: http(process.env.RPC ?? "https://forno.celo.org", { timeout: 20_000 }) });
  const bal = await pc.readContract({ address: G_DOLLAR, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [TEAM_SAFE] });
  console.log(`Safe ${TEAM_SAFE} holds ${g(bal)} G$; the batch sends ${g(totalGWei)} G$.`);
  if (bal < totalGWei) console.error("WARNING: the Safe doesn't hold enough G$ for this batch. Top it up before signing.");
} catch (err) {
  console.error(`Couldn't read the Safe's G$ balance (${(err as Error).message.slice(0, 80)}); check it in Safe{Wallet} before signing.`);
}
console.log(`\nWrote ${out} (checksum ${batch.meta.checksum}). Nothing was signed or sent.`);
