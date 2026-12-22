/**
 * One-off reconciliation of the onchain transaction count against the GoodDollar Builders figure.
 *
 *   cd ~/blockslide-worktrees/onchain-tx/frontend && read -rs "EXPLORER_API_KEY?Explorer key (hidden): " && export EXPLORER_API_KEY && npx vite-node scripts/txcount-reconcile.ts; unset EXPLORER_API_KEY
 *
 * Prints counts only. The key is read from the environment and never printed. Lists are cached in
 * ~/.cache/blockslide-txcount, so a rerun reuses everything already fetched.
 * Counts transactions from TX_SINCE up to (not including) 2026-12-20T00:00:00Z, i.e. through Sat 19 Dec UTC.
 */
import { EtherscanClient } from "../src/lib/txcount/etherscan";
import { TX_ADDRESSES, TX_CHAIN_ID, TX_SINCE_MS } from "../src/lib/txcount/config";
import { collectRange } from "../src/lib/txcount/engine";
import { CachingReader } from "../src/lib/txcount/cache";
import { homedir } from "node:os";
import { join } from "node:path";

const CUTOFF_MS = Date.parse("2026-12-20T00:00:00Z");
const GOODDOLLAR_FIGURE = 8224;
const ADDR_6816 = "0x6816e23a509a0c8ba9c5877ca5209574e7e5e112";

async function main() {
  const apiKey = process.env.EXPLORER_API_KEY;
  if (!apiKey) {
    console.error("EXPLORER_API_KEY is not set in this shell. See the command in the header of this script.");
    process.exit(1);
  }
  const client = new EtherscanClient({ apiKey, chainId: TX_CHAIN_ID, delayMs: 1000 });
  // Pages are cached on disk: a rerun (after a quota error, say) reuses them instead of starting over.
  const reader = new CachingReader(client, join(homedir(), ".cache", "blockslide-txcount"));
  const sinceBlock = await client.blockAt(TX_SINCE_MS, "after");
  const endBlock = await client.blockAt(CUTOFF_MS - 1000, "before");
  console.log(`window: blocks ${sinceBlock}..${endBlock} (2026-11-01 00:00Z to 2026-12-20 00:00Z)`);

  // Read each address once; the totals are unions of these sets.
  const perAddress = new Map<string, Map<string, number>>();
  for (const address of TX_ADDRESSES) {
    perAddress.set(address, await collectRange(reader, sinceBlock, endBlock, [address]));
  }
  const inWindow = (m: Map<string, number>) => [...m.values()].filter((ts) => ts >= TX_SINCE_MS && ts < CUTOFF_MS).length;
  const union = (addrs: readonly string[]) => {
    const all = new Map<string, number>();
    for (const a of addrs) for (const [h, ts] of perAddress.get(a) ?? []) all.set(h, ts);
    return all;
  };
  const all = inWindow(union(TX_ADDRESSES));
  const without = inWindow(union(TX_ADDRESSES.filter((a) => a !== ADDR_6816)));
  const diffPct = ((all - GOODDOLLAR_FIGURE) / GOODDOLLAR_FIGURE) * 100;

  console.log("");
  console.log("per address (distinct transactions touching it alone):");
  for (const address of TX_ADDRESSES) {
    console.log(`  ${address}  ${inWindow(perAddress.get(address) ?? new Map())}`);
  }
  console.log("");
  console.log(`all ${TX_ADDRESSES.length} addresses (deduped):  ${all}`);
  console.log(`without 0x6816 (team/admin):   ${without}`);
  console.log(`GoodDollar figure:             ${GOODDOLLAR_FIGURE}`);
  console.log(`difference (all vs figure):    ${diffPct.toFixed(2)}%`);
  console.log("");
  console.log(`API calls this run: ${reader.apiCalls}; cached lists reused: ${reader.hits}`);
}

main().catch((e) => {
  console.error(`reconcile failed: ${(e as Error).message}`);
  process.exit(1);
});
