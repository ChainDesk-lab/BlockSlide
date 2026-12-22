/**
 * Bounty prizes paid to players: the G$ the prize wallet has sent, read from Celo
 * (lib/prizeScan), plus the prizes recorded as paid outside Celo (config/prizePayouts).
 *
 * GET /api/prizes                -> totals
 * GET /api/prizes?address=0x...  -> totals and that wallet's prizes
 *
 * Amounts are G$ in wei, as decimal strings. `complete` is false until the scan has read every
 * block up to the chain head; callers must not present an incomplete total as final. No list of
 * winners is returned. If the chain can't be read and nothing has been read before, the route
 * answers 503 rather than reporting 0.
 */
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, isAddress, type PublicClient } from "viem";
import { celo } from "viem/chains";
import { scanPrizes, type PrizeScan } from "../../../src/lib/prizeScan";
import { offChainPrizePayments, offChainPrizeUsd } from "../../../src/config/prizePayouts";
import type { ScanStore } from "../../../src/lib/bountyEligibilityChain";
import { getRedis } from "../_lib/redis";
import { isPreviewReadOnlyError } from "../../../src/lib/previewReadOnly";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 60;

const RPC = (process.env.CELO_RPC_URLS ?? "https://forno.celo.org").split(",")[0].trim() || "https://forno.celo.org";
const CACHE_MS = 60_000;

const store: ScanStore = {
  async load(key) { const r = await getRedis(); return r ? await r.get(key) : null; },
  async save(key, value) {
    // A Preview never saves progress; the scan itself still answers.
    try { const r = await getRedis(); if (r) await r.set(key, value); } catch (e) { if (!isPreviewReadOnlyError(e)) throw e; }
  },
};

let client: PublicClient | null = null;
const getClient = () =>
  (client ??= createPublicClient({ chain: celo, transport: http(RPC, { timeout: 15_000, fetchOptions: { cache: "no-store" } }) }) as PublicClient);

let cached: { at: number; scan: PrizeScan } | null = null;
let inflight: Promise<PrizeScan> | null = null;

async function currentScan(): Promise<PrizeScan> {
  if (cached && cached.scan.complete && Date.now() - cached.at < CACHE_MS) return cached.scan;
  inflight ??= scanPrizes(getClient(), store)
    .then((scan) => { cached = { at: Date.now(), scan }; return scan; })
    .finally(() => { inflight = null; });
  return inflight;
}

export async function GET(request: NextRequest) {
  const raw = request.nextUrl.searchParams.get("address");
  if (raw !== null && !isAddress(raw, { strict: false })) {
    return NextResponse.json({ error: "bad_address", message: "address must be a 0x wallet address" }, { status: 400 });
  }
  let scan: PrizeScan;
  try {
    scan = await currentScan();
  } catch (err) {
    console.error("[prizes] scan failed:", (err as Error).message);
    if (!cached) {
      return NextResponse.json({ error: "prizes_unavailable", message: "Bounty prizes can't be read from Celo right now" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    scan = { ...cached.scan, complete: false };
  }
  const wallet = raw?.toLowerCase();
  return NextResponse.json(
    {
      complete: scan.complete,
      scannedTo: scan.scannedTo.toString(),
      head: scan.head.toString(),
      onChain: { totalWei: scan.totalWei.toString(), transfers: scan.transfers, winners: scan.byWallet.size },
      ...(wallet ? { wallet: { address: wallet, totalWei: (scan.byWallet.get(wallet) ?? 0n).toString() } } : {}),
      offChain: { usd: offChainPrizeUsd, payments: offChainPrizePayments.map(({ bountyIds, usd, method }) => ({ bountyIds, usd, method })) },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
