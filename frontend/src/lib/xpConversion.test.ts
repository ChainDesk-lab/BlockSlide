import { describe, expect, it } from "vitest";
import { claimRows, conversionView, currentWeek, estimateG, finishedWeeks, formatGWei, formatWat, OPENS_SOON_COPY, weekEndSec, weekRateNow, weekStartSec, xpConversionEnabled, type ConversionParams, type WeekState } from "./xpConversion";

const G = 10n ** 18n;
const MON_2026_12_21 = Date.UTC(2026, 11, 21) / 1000; // a Monday 00:00 UTC
const params: ConversionParams = { pool: 10_000n * G, ceiling: 4n * 10n ** 16n, minXp: 1_000n, capXp: 20_000n };
const open: WeekState = { pool: 10_000n * G, totalXp: 0n, ceiling: 4n * 10n ** 16n, rate: 0n, closed: false };
const base = { verified: true, spendableXp: 5_000n, params, week: open, personConvertedXp: 0n, nowSec: MON_2026_12_21 + 3 * 86_400 };

describe("the flag", () => {
  it("is off unless the build sets it to exactly true", () => {
    expect(xpConversionEnabled(undefined)).toBe(false);
    expect(xpConversionEnabled("")).toBe(false);
    expect(xpConversionEnabled("1")).toBe(false);
    expect(xpConversionEnabled("TRUE")).toBe(false);
    expect(xpConversionEnabled("true")).toBe(true);
  });
});

describe("weeks", () => {
  it("starts on Monday 00:00 UTC and ends at the next Monday", () => {
    expect(currentWeek(MON_2026_12_21)).toBe(currentWeek(MON_2026_12_21 + 86_399));
    expect(currentWeek(MON_2026_12_21 - 1)).toBe(currentWeek(MON_2026_12_21) - 1n);
    expect(weekEndSec(currentWeek(MON_2026_12_21))).toBe(MON_2026_12_21 + 7 * 86_400);
  });
});

describe("rate", () => {
  it("is the ceiling until anyone converts, then pool / total XP capped at the ceiling", () => {
    expect(weekRateNow(open)).toBe(params.ceiling);
    expect(weekRateNow({ ...open, totalXp: 1_000_000n })).toBe(10_000n * G / 1_000_000n); // 10,000 G$ / 1M XP = 0.01 G$ per XP
    expect(weekRateNow({ ...open, totalXp: 100_000n })).toBe(params.ceiling); // 0.1 > ceiling, so the ceiling
  });
  it("is the stored rate once the week is closed", () => {
    expect(weekRateNow({ ...open, totalXp: 1n, rate: 7n, closed: true })).toBe(7n);
  });
  it("shows an 'up to' label before anyone converts", () => {
    const v = conversionView(base);
    expect(v.rateLabel).toBe("Up to 0.04 G$ per XP");
    expect(v.poolLabel).toBe("10,000 G$ pool this week");
  });
});

describe("limits and blocks", () => {
  it("converts up to the smaller of spendable XP and the cap left this week", () => {
    expect(conversionView(base).maxConvertXp).toBe(5_000n);
    expect(conversionView({ ...base, personConvertedXp: 18_000n }).capLeftXp).toBe(2_000n);
    expect(conversionView({ ...base, personConvertedXp: 18_000n }).maxConvertXp).toBe(2_000n);
    expect(conversionView({ ...base, personConvertedXp: 20_000n }).blockedReason).toBe("You have used this week's cap.");
  });
  it("blocks unverified players, paused conversion, no pool, and below the minimum", () => {
    expect(conversionView({ ...base, verified: false }).canConvert).toBe(false);
    expect(conversionView({ ...base, verified: false }).blockedReason).toMatch(/Verify your identity/);
    expect(conversionView({ ...base, spendableXp: 999n }).blockedReason).toMatch(/at least 1,000 XP/);
  });
  it("says 'opens soon' instead of letting a conversion revert when the pool is not funded", () => {
    const unopened: WeekState = { ...open, pool: 0n };
    const v = conversionView({ ...base, week: unopened, freeWei: 9_999n * G });
    expect(v.opensSoon).toBe(true);
    expect(v.canConvert).toBe(false);
    expect(v.blockedReason).toBe(OPENS_SOON_COPY);
    expect(conversionView({ ...base, week: unopened, freeWei: null }).blockedReason).toBe(OPENS_SOON_COPY);
    expect(conversionView({ ...base, params: { ...params, capXp: 0n } }).blockedReason).toBe(OPENS_SOON_COPY);
    expect(conversionView({ ...base, week: unopened, params: { ...params, pool: 0n }, freeWei: 99_999n * G }).blockedReason).toBe(OPENS_SOON_COPY);
    // A week that is already open converts against its own reserved pool, whatever the next week's params say.
    expect(conversionView({ ...base, params: { ...params, pool: 0n } }).canConvert).toBe(true);
  });
  it("opens an unopened week once free G$ covers its pool, and keeps an open week converting whatever the free balance", () => {
    const unopened: WeekState = { ...open, pool: 0n };
    expect(conversionView({ ...base, week: unopened, freeWei: 10_000n * G }).canConvert).toBe(true);
    expect(conversionView({ ...base, freeWei: 0n }).canConvert).toBe(true);
  });
  it("shows the ceiling before the week opens, not 0", () => {
    const v = conversionView({ ...base, week: { ...open, pool: 0n }, freeWei: 0n });
    expect(v.rateWei).toBe(params.ceiling);
    expect(v.rateLabel).toMatch(/^Up to 0\.04 G\$ per XP$/);
    expect(v.ceilingLabel).toBe("0.04");
  });
  it("labels spendable and total XP apart, and the week end in WAT", () => {
    const v = conversionView({ ...base, totalXp: 4_064_980n });
    expect(v.spendableXp).toBe(5_000n);
    expect(v.totalXpLabel).toBe("4,064,980");
    expect(conversionView({ ...base, totalXp: null }).totalXpLabel).toBe("-");
    expect(v.weekEndsWatLabel).toBe("Mon 28 Dec, 01:00 WAT (00:00 UTC)");
  });
  it("can convert when every rule passes", () => {
    const v = conversionView(base);
    expect(v.canConvert).toBe(true);
    expect(v.blockedReason).toBeNull();
  });
  it("counts down to the end of the week", () => {
    expect(conversionView(base).endsInLabel).toBe("4 d 0 h left this week");
  });
});

describe("money formatting", () => {
  it("formats G$ with the decimals asked for and no trailing zeros", () => {
    expect(formatGWei(1_234_500_000_000_000_000n)).toBe("1.23");
    expect(formatGWei(40_000_000_000_000_000n, 4)).toBe("0.04");
    expect(formatGWei(3_000n * G)).toBe("3,000");
  });
  it("estimates the payout for an amount of XP at the current rate", () => {
    expect(estimateG(5_000n, 4n * 10n ** 16n)).toBe("200");
  });
});

describe("WAT labels", () => {
  it("shows a UTC Monday 00:00 as one hour later in WAT (UTC+1, no DST)", () => {
    expect(formatWat(MON_2026_12_21 + 7 * 86_400)).toBe("Mon 28 Dec, 01:00 WAT");
    expect(formatWat(Date.UTC(2026, 11, 31, 23, 30) / 1000)).toBe("Fri 1 Jan, 00:30 WAT");
  });
  const sec = (iso: string) => Date.parse(iso) / 1000;
  it("ends the week at the NEXT Monday for a mid-week timestamp (2026-12-28 21:00Z -> 2027-01-04 00:00Z)", () => {
    const now = sec("2026-12-28T21:00:00Z");
    expect(weekEndSec(currentWeek(now))).toBe(sec("2027-01-04T00:00:00Z"));
    expect(conversionView({ ...base, nowSec: now }).weekEndsWatLabel).toBe("Mon 4 Jan, 01:00 WAT (00:00 UTC)");
  });
  it("on the boundary, the new week starts and ends the following Monday (2027-01-04 00:00Z -> 2027-01-11 00:00Z)", () => {
    const now = sec("2027-01-04T00:00:00Z");
    expect(weekEndSec(currentWeek(now))).toBe(sec("2027-01-11T00:00:00Z"));
    expect(conversionView({ ...base, nowSec: now }).weekEndsWatLabel).toBe("Mon 11 Jan, 01:00 WAT (00:00 UTC)");
  });
  it("one second before the boundary still ends that Monday (2027-01-03 23:59:59Z -> 2027-01-04 00:00Z)", () => {
    expect(weekEndSec(currentWeek(sec("2027-01-03T23:59:59Z")))).toBe(sec("2027-01-04T00:00:00Z"));
  });
});

describe("copy", () => {
  it("has no emoji in player-facing text", () => {
    const texts = [conversionView(base).rateLabel, conversionView(base).endsInLabel, conversionView({ ...base, verified: false }).blockedReason ?? ""];
    for (const t of texts) expect(/\p{Extended_Pictographic}/u.test(t)).toBe(false);
  });
});

describe("claims", () => {
  // Week 2972 is the week of Mon 14 Dec 2026, the trial's first week in the contract tests.
  const wk = 2972n;
  const nowSec = weekStartSec(wk + 2n) + 3_600; // inside week wk+2

  it("looks at the finished weeks only, newest first", () => {
    const weeks = finishedWeeks(nowSec, 3);
    expect(weeks).toEqual([wk + 1n, wk, wk - 1n]);
    expect(finishedWeeks(weekStartSec(0n) + 3_600, 5)).toEqual([]);
  });

  it("weekStartSec is the Monday 00:00 UTC that currentWeek maps back to", () => {
    expect(currentWeek(weekStartSec(wk))).toBe(wk);
    expect(new Date(weekStartSec(wk) * 1000).getUTCDay()).toBe(1);
  });

  it("pays a closed week at its fixed rate", () => {
    const closed: WeekState = { pool: 10_000n * G, totalXp: 20_000n, ceiling: 4n * 10n ** 16n, rate: 25n * 10n ** 16n, closed: true };
    const { rows, totalWei } = claimRows([{ week: wk, xp: 1_000n, state: closed }]);
    expect(rows).toHaveLength(1);
    expect(rows[0].rateWei).toBe(25n * 10n ** 16n);
    expect(totalWei).toBe(1_000n * 25n * 10n ** 16n);
  });

  it("estimates an unclosed finished week with the close formula, capped at the ceiling", () => {
    const unclosed: WeekState = { pool: 10_000n * G, totalXp: 100_000n, ceiling: 4n * 10n ** 16n, rate: 0n, closed: false };
    // 10,000 G$ / 100,000 XP = 0.1 G$ per XP, above the 0.04 ceiling, so 0.04.
    expect(claimRows([{ week: wk, xp: 500n, state: unclosed }]).totalWei).toBe(500n * 4n * 10n ** 16n);
    const sparse: WeekState = { ...unclosed, totalXp: 400_000n };
    expect(claimRows([{ week: wk, xp: 500n, state: sparse }]).rows[0].rateWei).toBe(10_000n * G / 400_000n);
  });

  it("drops weeks with nothing converted or never opened, and sums the rest", () => {
    const a: WeekState = { pool: 10_000n * G, totalXp: 10_000n, ceiling: 4n * 10n ** 16n, rate: 4n * 10n ** 16n, closed: true };
    const { rows, totalWei } = claimRows([
      { week: wk + 1n, xp: 0n, state: a },
      { week: wk, xp: 200n, state: { ...a, pool: 0n, closed: false } },
      { week: wk - 1n, xp: 100n, state: a },
    ]);
    expect(rows.map((r) => r.week)).toEqual([wk - 1n]);
    expect(totalWei).toBe(100n * 4n * 10n ** 16n);
  });
});
