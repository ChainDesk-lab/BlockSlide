/**
 * One-off reconciliation of the onchain transaction count against the GoodDollar Builders figure.
 *
 *   read -rs EXPLORER_API_KEY; export EXPLORER_API_KEY
 *   npx vite-node scripts/txcount-reconcile.ts
 *   unset EXPLORER_API_KEY
 *
 * Prints counts only. The key is read from the environment and never printed.
 * Counts transactions from TX_SINCE up to (not including) 2026-12-20T00:00:00Z, i.e. through Sat 19 Dec UTC.
 */
import { EtherscanClient } from "../src/lib/txcount/etherscan";
import { TX_ADDRESSES, TX_CHAIN_ID, TX_SINCE_MS } from "../src/lib/txcount/config";
import { countUntil } from "../src/lib/txcount/engine";

const CUTOFF_MS = Date.parse("2026-12-20T00:00:00Z");
const GOODDOLLAR_FIGURE = 8224;
const ADDR_6816 = "0x6816e23a509a0c8ba9c5877ca5209574e7e5e112";

async function main() {
  const apiKey = process.env.EXPLORER_API_KEY;
  if (!apiKey) {
    console.error("EXPLORER_API_KEY is not set in this shell. See the command in the header of this script.");
    process.exit(1);
  }
  const reader = new EtherscanClient({ apiKey, chainId: TX_CHAIN_ID });
  const sinceBlock = await reader.blockAt(TX_SINCE_MS, "after");
  const endBlock = await reader.blockAt(CUTOFF_MS - 1000, "before");
  console.log(`window: blocks ${sinceBlock}..${endBlock} (2026-11-01 00:00Z to 2026-12-20 00:00Z)`);

  const all = await countUntil(reader, sinceBlock, CUTOFF_MS, endBlock, TX_ADDRESSES);
  const without = await countUntil(reader, sinceBlock, CUTOFF_MS, endBlock, TX_ADDRESSES.filter((a) => a !== ADDR_6816));

  const diffPct = ((all - GOODDOLLAR_FIGURE) / GOODDOLLAR_FIGURE) * 100;
  console.log(`all ${TX_ADDRESSES.length} addresses:           ${all}`);
  console.log(`without 0x6816 (team/admin): ${without}`);
  console.log(`GoodDollar figure:           ${GOODDOLLAR_FIGURE}`);
  console.log(`difference (all vs figure):  ${diffPct.toFixed(2)}%`);
}

main().catch((e) => {
  console.error(`reconcile failed: ${(e as Error).message}`);
  process.exit(1);
});
