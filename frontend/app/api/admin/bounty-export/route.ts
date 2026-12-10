/**
 * GET /api/admin/bounty-export?id=bounty-5[&format=json|csv][&funding=1]   (admins only; the /admin/payouts page)
 *
 * The final lists of a bounty with categories (lib/bountyExport): Top 5 by bounty XP, Shoppers and Daily
 * players qualifiers with their equal shares, and each day's top 3. Computed from the same chain scan as
 * the page (lib/bountyCategoriesServer), with GoodDollar verification read at the bounty's last block once
 * it has ended. Before the end, or while the scan or verification is incomplete, the lists are marked
 * provisional and must not be paid from.
 *
 * funding=1 adds the shared-funder check (lib/bountyExport bountyFundingFlags): CELO senders shared by
 * two or more qualifiers, or by a qualifier and a team wallet, and CELO sent to a qualifier by another
 * qualifier or a team wallet. It uses the referral payouts' Blockscout data (cached in Redis) and
 * infrastructure rules. It only informs the review; nothing is rejected automatically.
 */
import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "../../_lib/redis";
import { adminFromRequest } from "../../../../src/lib/adminSession";
import { bounties, TEAM_WALLETS } from "../../../../src/config/bounties";
import { computeCategories } from "../../../../src/lib/bountyCategoriesServer";
import { bountyFunderCandidates, bountyFundingFlags, finalLists, toCsv } from "../../../../src/lib/bountyExport";
import { infrastructureReason, knownInfrastructure, type AddressInfo } from "../../../../src/lib/funding";
import { addressInfoOf, fundingOf } from "../../../../src/lib/fundingStore";
import { FUNDING_WALLET_ADDRESS } from "../../../../src/lib/constants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
const FUNDING_BUDGET_MS = 30_000;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function GET(request: NextRequest) {
  const redis = await getRedis();
  if (!(await adminFromRequest(redis, request.headers.get("authorization")))) return json({ error: "unauthorized" }, 401);

  const id = request.nextUrl.searchParams.get("id") ?? "";
  const b = bounties.find((x) => x.id === id);
  if (!b?.categories) return json({ error: "not_found" }, 404);

  let result;
  try {
    result = await computeCategories(b.id);
  } catch (err) {
    console.error(`[admin/bounty-export] ${id}:`, (err as Error).message);
    return json({ error: "unavailable" }, 503);
  }
  if (!result || result.status === "upcoming") return json({ error: "not_started" }, 409);

  const final = result.status === "ended" && result.scanComplete && result.categories.scan.verificationAvailable;
  const days = result.categories.dayStarts.length - 1;
  const rows = finalLists({
    players: result.players, verified: result.verified, names: result.names,
    isTeam: (w) => !!b.excludeTeam && TEAM_WALLETS.includes(w),
    categories: b.categories, prizeTable: b.prizeTable ?? [], days: Math.min(result.categories.today ?? days, days),
  });
  const meta = {
    bountyId: b.id,
    title: b.title,
    window: `${b.startTime} (inclusive) to ${b.endTime} (exclusive)`,
    toBlock: result.toBlock?.toString() ?? null,
    verification: result.status === "ended" && b.verifiedAtEnd ? `isWhitelisted at block ${result.toBlock}` : "current (bounty not ended)",
    final,
    generatedAt: new Date().toISOString(),
  };

  if (request.nextUrl.searchParams.get("format") === "csv") {
    const header = [
      `${b.title} (${b.id}): final lists for review${final ? "" : " (PROVISIONAL: do not pay from this file)"}`,
      `Window ${meta.window}; last block ${meta.toBlock}; verification ${meta.verification}`,
      "Top 5 = XP earned in the window; Shoppers = paid Shop purchase transactions; Daily players = finished games on consecutive noon-to-noon WAT days",
      `Generated ${meta.generatedAt}`,
    ];
    return new NextResponse(toCsv(rows, header), {
      headers: { ...NO_STORE, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${b.id}-final-lists${final ? "" : "-provisional"}.csv"` },
    });
  }

  let funding: unknown = undefined;
  if (request.nextUrl.searchParams.get("funding") === "1") {
    if (!redis) return json({ error: "unavailable" }, 503);
    const deadline = Date.now() + FUNDING_BUDGET_MS;
    const qualifiers = [...new Set(rows.filter((r) => r.category !== "daily_top3").map((r) => r.wallet))];
    const team = [...TEAM_WALLETS];
    const records = await fundingOf(redis, [...qualifiers, ...team], deadline);
    const known = knownInfrastructure();
    for (const t of team) known.delete(t); // team wallets are checked, never skipped as infrastructure
    const candidates = bountyFunderCandidates(qualifiers, team, records, known);
    const infos: Record<string, AddressInfo | null> = candidates.length ? await addressInfoOf(redis, candidates, deadline) : {};
    const looked = new Map(candidates.map((a) => [a, infos[a] ? infrastructureReason(infos[a] as AddressInfo) : null]));
    const flags = bountyFundingFlags({
      qualifiers, team, funding: records, gasWallet: FUNDING_WALLET_ADDRESS,
      infrastructure: (a) => known.has(a) || Boolean(looked.get(a)),
    });
    const missing = Object.keys(records).filter((a) => records[a] === null);
    const incomplete = Object.keys(records).filter((a) => records[a] && !records[a]?.complete);
    funding = {
      qualifiers: qualifiers.length,
      flags,
      ignored: [...looked].filter(([, why]) => why).map(([address, reason]) => ({ address, reason })),
      missing, incomplete, unreadFunders: candidates.filter((a) => !infos[a]),
      partial: missing.length > 0 || incomplete.length > 0 || candidates.some((a) => !infos[a]),
    };
  }

  return json({ ...meta, rows, ...(funding ? { funding } : {}) });
}
