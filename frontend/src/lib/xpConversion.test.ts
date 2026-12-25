import { describe, expect, it } from "vitest";
import { conversionView, currentWeek, estimateG, formatGWei, weekEndSec, weekRateNow, xpConversionEnabled, type ConversionParams, type WeekState } from "./xpConversion";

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
    expect(conversionView({ ...base, params: { ...params, capXp: 0n } }).blockedReason).toMatch(/paused/);
    expect(conversionView({ ...base, params: { ...params, pool: 0n } }).blockedReason).toMatch(/No G\$ pool/);
    expect(conversionView({ ...base, spendableXp: 999n }).blockedReason).toMatch(/at least 1,000 XP/);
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

describe("copy", () => {
  it("has no emoji in player-facing text", () => {
    const texts = [conversionView(base).rateLabel, conversionView(base).endsInLabel, conversionView({ ...base, verified: false }).blockedReason ?? ""];
    for (const t of texts) expect(/\p{Extended_Pictographic}/u.test(t)).toBe(false);
  });
});
