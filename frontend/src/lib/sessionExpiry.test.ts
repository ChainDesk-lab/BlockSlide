import { describe, expect, it } from "vitest";
import { HEADER_SHOW_AFTER_SECS, SESSION_LIMIT_SECS, WARN_AFTER_SECS, endedForSave, expiryView, formatLeft } from "./sessionExpiry";

const START = 1_000_000;
const at = (elapsedSecs: number) => expiryView(START, START + elapsedSecs);

describe("expiryView timing", () => {
  it("shows nothing for the first 1h30", () => {
    const v = at(HEADER_SHOW_AFTER_SECS - 1);
    expect(v.showHeader).toBe(false);
    expect(v.showBanner).toBe(false);
  });
  it("shows the session time left in the header from 1h30", () => {
    const v = at(HEADER_SHOW_AFTER_SECS);
    expect(v.showHeader).toBe(true);
    expect(v.showBanner).toBe(false);
    expect(v.secondsLeft).toBe(SESSION_LIMIT_SECS - HEADER_SHOW_AFTER_SECS);
  });
  it("does not show the banner one second before 1h45", () => {
    expect(at(WARN_AFTER_SECS - 1).showBanner).toBe(false);
  });
  it("shows the banner at 1h45, with 15 minutes left", () => {
    const v = at(WARN_AFTER_SECS);
    expect(v.showBanner).toBe(true);
    expect(v.secondsLeft).toBe(15 * 60);
    expect(v.expired).toBe(false);
  });
  it("counts down to zero and then reports expired, with no banner", () => {
    expect(at(SESSION_LIMIT_SECS - 1).secondsLeft).toBe(1);
    const done = at(SESSION_LIMIT_SECS);
    expect(done.secondsLeft).toBe(0);
    expect(done.expired).toBe(true);
    expect(done.showBanner).toBe(false);
  });
});

describe("background return", () => {
  // A tab in the background gets no timer ticks, so the first clock it sees can be far past the warning.
  // The view is computed from the wall clock, so coming back at 1h50 shows the banner at once.
  const ONE_HOUR_FIFTY = 110 * 60;
  it("returning with under 15 minutes left shows the banner immediately", () => {
    const v = at(ONE_HOUR_FIFTY);
    expect(v.showBanner).toBe(true);
    expect(v.secondsLeft).toBe(10 * 60);
  });
  it("returning after the session ended shows expired, not a stale countdown", () => {
    expect(at(SESSION_LIMIT_SECS + 3600).expired).toBe(true);
  });
});

describe("formatLeft", () => {
  it("formats mm:ss", () => {
    expect(formatLeft(15 * 60)).toBe("15:00");
    expect(formatLeft(9)).toBe("0:09");
    expect(formatLeft(0)).toBe("0:00");
  });
});

describe("endedForSave (Save now)", () => {
  const run = { board: [], score: 4820, highestTile: 512, moveCount: 388, over: false, won: false };
  it("ends the run and keeps the score, tile and moves exactly", () => {
    const ended = endedForSave(run)!;
    expect(ended.over).toBe(true);
    expect(ended.score).toBe(4820);
    expect(ended.highestTile).toBe(512);
    expect(ended.moveCount).toBe(388);
  });
  it("leaves an already-ended run unchanged", () => {
    const over = { ...run, over: true };
    expect(endedForSave(over)).toBe(over);
  });
  it("returns null when there is no run", () => {
    expect(endedForSave(null)).toBeNull();
  });
});
