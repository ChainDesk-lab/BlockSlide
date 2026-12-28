/**
 * XP to G$ conversion: the profile card's rules and math. Pure, so the rules are tested without a chain.
 * The contract (docs/design/XP_CONVERSION.md) is the authority; these numbers mirror it.
 *
 * A week runs Monday 00:00 UTC to the next Monday. Converted XP is shared out after the week ends, at
 * min(pool / total converted XP, ceiling) G$ per XP. Rate and cap are shown as "so far": the rate moves
 * until the week closes.
 */

export const XP_CONVERSION_FLAG_ON = "true";

/** Off unless a build sets NEXT_PUBLIC_XP_CONVERSION=true. Read at build time (next.config.mjs). */
export function xpConversionEnabled(flag: string | undefined): boolean {
  return flag === XP_CONVERSION_FLAG_ON;
}

export const XP_CONVERSION_ENABLED = xpConversionEnabled(process.env.NEXT_PUBLIC_XP_CONVERSION);

const WEEK_SEC = 7 * 86_400;
const WEEK_OFFSET_SEC = 3 * 86_400; // week 0 started before 1970; Monday 00:00 UTC is 3 days past Thursday 00:00
const WEI = 10n ** 18n;

export interface ConversionParams { pool: bigint; ceiling: bigint; minXp: bigint; capXp: bigint }
export interface WeekState { pool: bigint; totalXp: bigint; ceiling: bigint; rate: bigint; closed: boolean }

/** The conversion week that contains `nowSec` (Unix seconds). */
export function currentWeek(nowSec: number): bigint {
  return BigInt(Math.floor((nowSec + WEEK_OFFSET_SEC) / WEEK_SEC));
}

/** Unix second the week ends (the next Monday 00:00 UTC). */
export function weekEndSec(week: bigint): number {
  return Number((week + 1n) * BigInt(WEEK_SEC) - BigInt(WEEK_OFFSET_SEC));
}

/** G$ per XP for the week as it stands: the final rate once closed, else what it would close at now. */
export function weekRateNow(w: WeekState): bigint {
  if (w.closed) return w.rate;
  if (w.totalXp === 0n) return w.pool === 0n ? 0n : w.ceiling;
  const r = w.pool / w.totalXp;
  return r > w.ceiling ? w.ceiling : r;
}

const WAT_OFFSET_SEC = 3_600; // Africa/Lagos is UTC+1 all year (no daylight saving), so a fixed offset is exact.
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A Unix second as a WAT label, e.g. "Mon 28 Dec, 01:00 WAT". */
export function formatWat(sec: number): string {
  const d = new Date((sec + WAT_OFFSET_SEC) * 1000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}, ${hh}:${mm} WAT`;
}

export const OPENS_SOON_COPY = "Conversion opens soon.";

export function formatGWei(wei: bigint, maxDecimals = 2): string {
  const whole = wei / WEI;
  const frac = wei % WEI;
  if (maxDecimals === 0 || frac === 0n) return whole.toLocaleString("en-US");
  const digits = (frac + WEI).toString().slice(1, 1 + maxDecimals).replace(/0+$/, "");
  return digits ? `${whole.toLocaleString("en-US")}.${digits}` : whole.toLocaleString("en-US");
}

/** Blocks shown on the card, in the order a player needs them. */
export interface ConversionInput {
  verified: boolean;
  spendableXp: bigint;
  params: ConversionParams | null;
  week: WeekState | null;
  /** XP this wallet's verified person has already converted this week. */
  personConvertedXp: bigint;
  nowSec: number;
  /** The wallet's lifetime XP (contract xp). Null while unknown. */
  totalXp?: bigint | null;
  /** Free G$ in the contract: its balance minus what is reserved for open weeks. Null while unknown. */
  freeWei?: bigint | null;
}

export interface ConversionView {
  /** Whether the Convert button can run now. */
  canConvert: boolean;
  /** Why it can't, in the player's words. Null when it can. */
  blockedReason: string | null;
  /** "0.04 G$ per XP" or "Up to 0.04 G$ per XP" before anyone converts. */
  rateLabel: string;
  /** G$ the player would get for every XP right now (for the estimate line). */
  rateWei: bigint;
  /** Pool reserved for the week, in G$. */
  poolLabel: string;
  /** Limits, for the lines under the rate. */
  minXp: bigint;
  capXp: bigint;
  capLeftXp: bigint;
  maxConvertXp: bigint;
  spendableXp: bigint;
  endsInLabel: string;
  /** The contract ceiling in G$ per XP, e.g. "0.2". */
  ceilingLabel: string;
  /** Lifetime XP, shown apart from spendable XP. "-" while unknown. */
  totalXpLabel: string;
  /** When the week ends, which is also when claims open: "Mon 28 Dec, 01:00 WAT (00:00 UTC)". */
  weekEndsWatLabel: string;
  /** True when the week has no pool and the contract cannot open one yet (or conversion is off). */
  opensSoon: boolean;
}

export function conversionView(input: ConversionInput): ConversionView {
  const p = input.params;
  const w = input.week;
  const capLeft = p && p.capXp > 0n ? (p.capXp > input.personConvertedXp ? p.capXp - input.personConvertedXp : 0n) : 0n;
  const maxConvert = p ? (input.spendableXp < capLeft ? input.spendableXp : capLeft) : 0n;
  // A week is funded once it is open, or when the free G$ covers its pool. Until then the rate shown is the
  // ceiling ("up to"), using the pool the week will open with. An unknown balance counts as unfunded.
  const weekOpen = !!w && w.pool > 0n;
  const funded = weekOpen || (!!p && p.pool > 0n && (input.freeWei ?? 0n) >= p.pool);
  const opensSoon = !funded || !p || p.capXp === 0n;
  const shown: WeekState | null = weekOpen ? w : p ? { pool: p.pool, totalXp: 0n, ceiling: p.ceiling, rate: 0n, closed: false } : null;
  const rateWei = shown ? weekRateNow(shown) : 0n;
  const ceiling = p?.ceiling ?? 0n;
  const rateLabel = shown && shown.totalXp === 0n && rateWei > 0n
    ? `Up to ${formatGWei(ceiling, 4)} G$ per XP`
    : `${formatGWei(rateWei, 4)} G$ per XP`;

  let blockedReason: string | null = null;
  if (!input.verified) blockedReason = "Verify your identity with GoodDollar to convert XP.";
  else if (opensSoon || !p) blockedReason = OPENS_SOON_COPY;
  else if (input.spendableXp < p.minXp) blockedReason = `You need at least ${p.minXp.toLocaleString("en-US")} XP to convert.`;
  else if (capLeft === 0n) blockedReason = "You have used this week's cap.";

  const endsIn = Math.max(0, weekEndSec(currentWeek(input.nowSec)) - input.nowSec);
  const days = Math.floor(endsIn / 86_400);
  const hours = Math.floor((endsIn % 86_400) / 3_600);
  const endsInLabel = days > 0 ? `${days} d ${hours} h left this week` : `${hours} h left this week`;

  return {
    canConvert: blockedReason === null && maxConvert > 0n,
    blockedReason,
    rateLabel,
    rateWei,
    poolLabel: `${formatGWei(p?.pool ?? 0n, 0)} G$ pool this week`,
    minXp: p?.minXp ?? 0n,
    capXp: p?.capXp ?? 0n,
    capLeftXp: capLeft,
    maxConvertXp: maxConvert,
    spendableXp: input.spendableXp,
    endsInLabel,
    ceilingLabel: formatGWei(ceiling, 4),
    totalXpLabel: input.totalXp == null ? "-" : input.totalXp.toLocaleString("en-US"),
    weekEndsWatLabel: `${formatWat(weekEndSec(currentWeek(input.nowSec)))} (00:00 UTC)`,
    opensSoon,
  };
}

/** The G$ a conversion of `xp` would pay at the current rate. An estimate: the final rate is set when the week closes. */
export function estimateG(xp: bigint, rateWei: bigint): string {
  return formatGWei(xp * rateWei, 2);
}

// ─── Claims ───────────────────────────────────────────────────────────────────
//
// A finished week pays each converter `convertedXp × rate`. Everything needed is public on the contract:
// convertedXp(week, wallet), conversionWeeks(week) (pool, totalXp, ceiling, rate, closed). The contract has
// no expiry, so a finished week stays claimable until it is claimed.

/** How many finished weeks the card looks back over. Conversions run for a few weeks at a time in the trial. */
export const CLAIM_SCAN_WEEKS = 26;

/** Unix second a week starts (its Monday 00:00 UTC). */
export function weekStartSec(week: bigint): number {
  return Number(week * BigInt(WEEK_SEC) - BigInt(WEEK_OFFSET_SEC));
}

/** The finished weeks to look at, newest first: the last `scanWeeks` weeks before the current one. */
export function finishedWeeks(nowSec: number, scanWeeks = CLAIM_SCAN_WEEKS): bigint[] {
  const cur = currentWeek(nowSec);
  const out: bigint[] = [];
  for (let i = 1n; i <= BigInt(scanWeeks); i++) {
    const w = cur - i;
    if (w < 0n) break;
    out.push(w);
  }
  return out;
}

export interface WeekClaim { week: bigint; xp: bigint; rateWei: bigint; amountWei: bigint; }
export interface ClaimRows { rows: WeekClaim[]; totalWei: bigint }

/**
 * What each finished week pays this wallet. A closed week pays its fixed rate. An unclosed finished week pays
 * the rate it would close at, which is the same formula the contract uses at close, and nothing changes after
 * the week ends. Weeks with nothing converted, or never opened, are left out.
 */
export function claimRows(
  entries: { week: bigint; xp: bigint; state: WeekState | null }[],
): ClaimRows {
  const rows: WeekClaim[] = [];
  let totalWei = 0n;
  for (const e of entries) {
    if (e.xp === 0n || !e.state || e.state.pool === 0n) continue;
    const rateWei = weekRateNow(e.state);
    const amountWei = e.xp * rateWei;
    rows.push({ week: e.week, xp: e.xp, rateWei, amountWei });
    totalWei += amountWei;
  }
  rows.sort((a, b) => (a.week > b.week ? -1 : a.week < b.week ? 1 : 0));
  return { rows, totalWei };
}
