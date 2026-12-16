/**
 * The owner-approved one-off referral payout for WolGan (src/lib/manualReferralPayout.ts MANUAL_PAYOUT):
 * every wallet recorded as joining through his link before rules version 2 went live
 * (7 Dec 2026 17:29:00 UTC), verified or not, at 2,635 G$ each. It creates a payout REQUEST; it signs,
 * sends and pays nothing. An admin pays it and marks it paid on /admin/payouts as usual.
 *
 *   cd frontend
 *   REDIS_URL='<production redis url>' npx vite-node scripts/manual-referral-payout.ts            # dry run
 *   REDIS_URL='<production redis url>' npx vite-node scripts/manual-referral-payout.ts --apply    # create it
 *
 * Dry run (default): prints every referral with when it joined and whether another request already
 * holds it, then the count and the total in G$. Referrals that joined after the cutoff or are already in
 * a pending or paid request are excluded. Nothing is written.
 *
 * --apply: refuses if he has a pending request or an already-paid one-off. Otherwise it first writes a
 * backup of every Redis key it changes (payouts:v1:requests, payouts:v1:claimed) to a new timestamped
 * JSON file, then reserves the referrals and saves ONE pending request (rules "manual-oneoff-2026-12",
 * the approval note, paid to his own wallet). Every write is printed. To undo before paying, reject the
 * request on /admin/payouts, which releases its referrals.
 *
 * Options: --backup-dir <dir> (default ~/blockslide-backups/manual-referral-payout), RPC (default
 * https://forno.celo.org; GoodDollar verification, read only, for the counts saved with the request).
 * REDIS_URL is never printed.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { createClient } from "redis";
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { celo } from "viem/chains";
import { IDENTITY_ADDRESS } from "../src/lib/constants";
import { guardedRedis, runManualPayout } from "../src/lib/manualReferralPayout";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const dirAt = args.indexOf("--backup-dir");
const backupDir = dirAt >= 0 && args[dirAt + 1] ? args[dirAt + 1] : join(homedir(), "blockslide-backups", "manual-referral-payout");
const url = process.env.REDIS_URL;
if (!url) {
  console.error("REDIS_URL is not set.");
  process.exit(1);
}

const chain = createPublicClient({ chain: celo, transport: http(process.env.RPC || "https://forno.celo.org", { retryCount: 3, timeout: 15_000 }) });
const identityAbi = parseAbi(["function isWhitelisted(address) view returns (bool)"]);

/** isWhitelisted for each wallet, now; null if Celo couldn't be read after three tries. */
async function verify(addresses: string[]): Promise<Record<string, boolean | null> | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const out: Record<string, boolean | null> = {};
      for (let i = 0; i < addresses.length; i += 150) {
        const group = addresses.slice(i, i + 150);
        const res = await chain.multicall({
          allowFailure: true,
          contracts: group.map((a) => ({ address: IDENTITY_ADDRESS, abi: identityAbi, functionName: "isWhitelisted" as const, args: [a as Address] as const })),
        });
        group.forEach((a, j) => { out[a] = res[j].status === "success" ? (res[j].result as boolean) : null; });
      }
      if (Object.values(out).every((v) => v !== null)) return out;
    } catch { /* try again */ }
  }
  return null;
}

const client = createClient({ url, socket: { connectTimeout: 10_000, reconnectStrategy: false } });
client.on("error", () => {}); // reported below without the URL

async function main() {
  await client.connect();
  const redis = guardedRedis((cmd) => client.sendCommand(cmd), (line) => console.log(line));
  await runManualPayout(redis, { apply, backupDir, verify, log: (line) => console.log(line) });
}

main()
  .then(() => client.quit())
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message.split(url).join("<REDIS_URL>") : e);
    await client.quit().catch(() => {});
    process.exit(1);
  });
