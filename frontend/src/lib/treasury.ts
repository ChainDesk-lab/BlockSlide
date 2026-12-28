/**
 * The game treasury: the G$ the game contract holds, what part of it is reserved for XP to G$ conversion
 * weeks (owed to converters), and what is free for rewards and new weekly pools.
 *
 * The alert compares the FREE treasury with TREASURY_ALERT_G (whole G$, default 20,000): reserved G$ is already
 * owed, so only free G$ can pay milestone rewards and open the next conversion week. Before the XP conversion
 * upgrade the contract has no conversionReserved(), so reserved is 0 and free is the whole balance.
 *
 * `decideTreasuryAlert` is pure: the cron route (app/api/treasury/check) feeds it the last saved state and a fresh
 * reading and sends what it returns. It alerts once when the treasury goes low, reminds once a day while it
 * stays low, and says when it has recovered (5% above the threshold, so a balance hovering at the line doesn't
 * flap). Nothing here moves G$.
 */
import { createPublicClient, erc20Abi, fallback, http, parseAbi, type PublicClient } from "viem";
import { celo } from "viem/chains";
import { G_DOLLAR_ADDRESS, GAME2048_ADDRESS } from "./constants";

export const TREASURY_ALERT_DEFAULT_G = 20_000;
export const REMINDER_MS = 24 * 60 * 60 * 1000;
/** Recovery needs free ≥ threshold × (1 + 5%). */
export const RECOVERY_MARGIN_BPS = 500n;
export const TREASURY_ALERT_KEY = "treasury:alert:v1";
const WEI = 10n ** 18n;

const conversionAbi = parseAbi([
  "function conversionReserved() view returns (uint256)",
  "function conversionParams() view returns (uint256 pool, uint256 ceiling, uint256 minXp, uint256 capXp)",
  "function IMPLEMENTATION_VERSION() view returns (uint256)",
]);

/** TREASURY_ALERT_G as wei: a whole number of G$ above 0, else the 20,000 G$ default. */
export function alertThresholdWei(raw: string | undefined = process.env.TREASURY_ALERT_G): bigint {
  const s = raw?.trim().replace(/[_,]/g, "") ?? "";
  if (!/^\d{1,12}$/.test(s) || BigInt(s) === 0n) return BigInt(TREASURY_ALERT_DEFAULT_G) * WEI;
  return BigInt(s) * WEI;
}

export interface TreasuryReading {
  /** G$ the game contract holds (wei). */
  balance: bigint;
  /** G$ reserved for open or unclaimed conversion weeks (wei); 0 before the upgrade. */
  reserved: bigint;
  /** balance − reserved (wei). */
  free: bigint;
  /** The weekly conversion pool the Safe has set (wei); 0 when off or before the upgrade. */
  weeklyPool: bigint;
  /** Whether the live implementation has XP conversion. */
  conversionLive: boolean;
  block: bigint;
}

const RPC_URLS = (process.env.CELO_RPC_URLS || "").split(",").map((u) => u.trim()).filter(Boolean);

export function treasuryClient(): PublicClient {
  return createPublicClient({
    chain: celo,
    transport: fallback((RPC_URLS.length ? RPC_URLS : ["https://forno.celo.org"]).map((u) => http(u, { timeout: 10_000 }))),
  }) as PublicClient;
}

/** One consistent reading (every call at the same block). */
export async function readTreasury(client: PublicClient = treasuryClient()): Promise<TreasuryReading> {
  const block = await client.getBlockNumber();
  const at = { blockNumber: block } as const;
  const balance = await client.readContract({ address: G_DOLLAR_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [GAME2048_ADDRESS], ...at });
  let conversionLive = false;
  try {
    // V9 added the conversion settings; V8 and earlier have no IMPLEMENTATION_VERSION >= 9.
    conversionLive = (await client.readContract({ address: GAME2048_ADDRESS, abi: conversionAbi, functionName: "IMPLEMENTATION_VERSION", ...at })) >= 9n;
  } catch {
    conversionLive = false; // the function doesn't exist before the upgrade
  }
  if (!conversionLive) return { balance, reserved: 0n, free: balance, weeklyPool: 0n, conversionLive, block };
  const [reserved, params] = await Promise.all([
    client.readContract({ address: GAME2048_ADDRESS, abi: conversionAbi, functionName: "conversionReserved", ...at }),
    client.readContract({ address: GAME2048_ADDRESS, abi: conversionAbi, functionName: "conversionParams", ...at }),
  ]);
  const weeklyPool = params[0];
  return { balance, reserved, free: balance > reserved ? balance - reserved : 0n, weeklyPool, conversionLive, block };
}

// ─── The alert ──────────────────────────────────────────────────────────────

export interface TreasuryAlertState {
  low: boolean;
  /** When the treasury was first seen low in this episode (ms). */
  since: number | null;
  /** When the last message about it was sent (ms). */
  lastSentAt: number | null;
}
export type AlertKind = "low" | "reminder" | "recovered";
export interface AlertDecision {
  send: AlertKind | null;
  /** The state to save once the message (if any) has been sent. */
  next: TreasuryAlertState;
}

export const QUIET: TreasuryAlertState = { low: false, since: null, lastSentAt: null };

export function isLow(free: bigint, threshold: bigint): boolean {
  return free < threshold;
}
export function hasRecovered(free: bigint, threshold: bigint): boolean {
  return free >= threshold + (threshold * RECOVERY_MARGIN_BPS) / 10_000n;
}

export function decideTreasuryAlert(prev: TreasuryAlertState | null, free: bigint, threshold: bigint, now: number): AlertDecision {
  const s = prev ?? QUIET;
  if (!s.low) {
    if (!isLow(free, threshold)) return { send: null, next: s };
    return { send: "low", next: { low: true, since: now, lastSentAt: now } };
  }
  if (hasRecovered(free, threshold)) return { send: "recovered", next: { ...QUIET, lastSentAt: now } };
  // Back at or above the line but not yet 5% over it: no reminder, still counted as low.
  if (!isLow(free, threshold)) return { send: null, next: s };
  if (s.lastSentAt === null || now - s.lastSentAt >= REMINDER_MS) return { send: "reminder", next: { ...s, lastSentAt: now } };
  return { send: null, next: s };
}

export function parseAlertState(raw: string | null): TreasuryAlertState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<TreasuryAlertState>;
    if (typeof v.low !== "boolean") return null;
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
    return { low: v.low, since: num(v.since), lastSentAt: num(v.lastSentAt) };
  } catch {
    return null;
  }
}

/** "66,945 G$", rounded down to whole G$. */
export function formatG(wei: bigint): string {
  return `${(wei / WEI).toLocaleString("en-US")} G$`;
}

const BLOCKSCOUT = `https://celo.blockscout.com/address/${GAME2048_ADDRESS}`;

/** The Telegram message (HTML). */
export function alertMessage(kind: AlertKind, r: TreasuryReading, threshold: bigint, since: number | null, now: number): string {
  const parts = r.conversionLive
    ? `Free <b>${formatG(r.free)}</b> (balance ${formatG(r.balance)}, of which ${formatG(r.reserved)} is reserved for XP conversion claims).`
    : `Balance <b>${formatG(r.balance)}</b>.`;
  const cover = r.weeklyPool > 0n ? ` That covers ${r.free / r.weeklyPool} more weekly pool${r.free / r.weeklyPool === 1n ? "" : "s"} of ${formatG(r.weeklyPool)}.` : "";
  const link = `<a href="${BLOCKSCOUT}">Game contract on Blockscout</a>`;
  if (kind === "recovered") {
    return `✅ <b>BlockSlide treasury recovered</b>\n${parts} Back above the ${formatG(threshold)} alert line.\n${link}`;
  }
  const days = since !== null ? Math.floor((now - since) / REMINDER_MS) : 0;
  const head = kind === "low" ? "⚠️ <b>BlockSlide treasury low</b>" : `⚠️ <b>BlockSlide treasury still low</b> (day ${days + 1})`;
  return [
    head,
    `${parts} The alert line is ${formatG(threshold)}.${cover}`,
    "To act: the Safe tops up the treasury (fundTreasury), or sets the conversion pool to 0 (scripts/release/make-v9-safe-batch.ts with ACTION=pool-off). Milestone rewards are only paid from free G$.",
    link,
  ].join("\n");
}

/** The public JSON shape (wei as decimal strings). */
export function treasuryJson(r: TreasuryReading, threshold: bigint, now: number) {
  return {
    balance: r.balance.toString(),
    reserved: r.reserved.toString(),
    free: r.free.toString(),
    weeklyPool: r.weeklyPool.toString(),
    threshold: threshold.toString(),
    low: isLow(r.free, threshold),
    conversionLive: r.conversionLive,
    block: r.block.toString(),
    checkedAt: now,
  };
}
export type TreasuryJson = ReturnType<typeof treasuryJson>;
