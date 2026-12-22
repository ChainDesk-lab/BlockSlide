/**
 * GET /api/admin/ledger/export: the G$ ledger as CSV, one row per player (admins only: a session
 * from /api/admin/session or the owner key, as `Authorization: Bearer …`).
 *
 * Every wallet with an entry is listed, team wallets too (marked team_wallet=yes); amounts are exact
 * G$ decimals. The ubi_contribution_g column is reserved and empty until the 5% UBI is counted.
 */
import { NextResponse } from "next/server";
import { getRedis } from "../../../_lib/redis";
import { ADMIN_WALLETS } from "../../../../../src/config/admins";
import { adminFromRequest } from "../../../../../src/lib/adminSession";
import { allEntries } from "../../../../../src/lib/ledger/feed";
import { loadLedger, sideEntries } from "../../../../../src/lib/ledger/store";
import { byPlayer, ledgerCsv } from "../../../../../src/lib/ledger/view";
import { registryUsernames } from "../../../../../src/lib/referralStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const redis = await getRedis();
  if (!(await adminFromRequest(redis, request.headers.get("authorization")))) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  if (!redis) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: noStore });

  const load = await loadLedger(redis);
  if (load.status !== "ok") return NextResponse.json({ error: `ledger_${load.status}` }, { status: 503, headers: noStore });
  const { referrals, withdrawals, payouts } = await sideEntries(redis);
  const players = byPlayer(allEntries(load.state, referrals, withdrawals, payouts));
  const addresses = [...players.keys()];
  const names = await registryUsernames(redis, addresses);
  const team = new Set(ADMIN_WALLETS);
  const rows = [...players.entries()]
    .map(([address, p]) => ({ ...p, address, username: names[address] ?? null, team: team.has(address) }))
    .sort((a, b) => {
      const va = a.earned + a.spent + a.withdrawn, vb = b.earned + b.spent + b.withdrawn;
      return vb > va ? 1 : vb < va ? -1 : a.address.localeCompare(b.address);
    });

  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(ledgerCsv(rows), {
    headers: {
      ...noStore,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="blockslide-gdollar-ledger-${day}.csv"`,
      "X-Ledger-Checkpoint": String(load.state.checkpointBlock),
      "X-Ledger-Complete": String(load.state.headSeen !== undefined && load.state.checkpointBlock >= load.state.headSeen),
    },
  });
}
