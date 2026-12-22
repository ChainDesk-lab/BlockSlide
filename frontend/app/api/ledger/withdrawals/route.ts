import { previewWritesGuard } from "../../_lib/previewGuard";
/**
 * POST /api/ledger/withdrawals { txHash, from, to, amountWei }: the app reports a Send G$ it made.
 *
 * Counted only after the transaction is checked on Celo (src/lib/ledger/withdrawals.ts): it
 * succeeded, was sent by `from`, holds a G$ Transfer from `from` to `to` for exactly `amountWei`,
 * and was mined within the hour before this report. Not mined yet: kept as pending and checked
 * again by the ledger refresh. Each transfer is stored once, keyed by its block and log index.
 */
import { NextResponse } from "next/server";
import { rpcClients } from "../../../../src/lib/ledger/scan";
import { getClient } from "../../../../src/lib/ledger/store";
import { parseClaim, recordWithdrawal } from "../../../../src/lib/ledger/withdrawals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 30;

const noStore = { "Cache-Control": "no-store" };

async function POST_impl(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "bad_json" }, { status: 400, headers: noStore }); }
  const claim = parseClaim(body);
  if (typeof claim === "string") return NextResponse.json({ error: "bad_request", message: claim }, { status: 400, headers: noStore });

  const redis = await getClient();
  if (!redis) return NextResponse.json({ error: "ledger_unavailable" }, { status: 503, headers: noStore });
  try {
    const r = await recordWithdrawal(redis, rpcClients(), claim);
    const status = r.status === "rejected" ? (r.reason === "too_many_pending" ? 503 : 422) : r.status === "pending" ? 202 : 200;
    return NextResponse.json(r, { status, headers: noStore });
  } catch (e) {
    // No RPC could read the transaction: the app may retry; nothing was stored.
    return NextResponse.json({ error: "rpc_unavailable", message: (e as Error).message }, { status: 503, headers: noStore });
  }
}

export const POST = previewWritesGuard(POST_impl);
