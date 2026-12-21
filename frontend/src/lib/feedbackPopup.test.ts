import { describe, expect, it } from "vitest";
import { feedbackPopupDue, watDayKey } from "./feedbackPopup";

describe("feedbackPopupDue (one popup at a time)", () => {
  const ok = { feedbackDue: true, christmasShowing: false, sheetOpen: false, journeyOpen: false };
  it("shows after a finished game once the sheet and journey are closed", () => {
    expect(feedbackPopupDue(ok)).toBe(true);
  });
  it("waits while another popup, the game-over sheet or the journey map is open", () => {
    expect(feedbackPopupDue({ ...ok, christmasShowing: true })).toBe(false);
    expect(feedbackPopupDue({ ...ok, sheetOpen: true })).toBe(false);
    expect(feedbackPopupDue({ ...ok, journeyOpen: true })).toBe(false);
    expect(feedbackPopupDue({ ...ok, feedbackDue: false })).toBe(false);
  });
});

describe("watDayKey", () => {
  it("is the WAT calendar day, so 23:30 UTC is already the next day in Lagos", () => {
    expect(watDayKey(new Date("2026-12-21T22:30:00Z"))).toBe("2026-12-21");
    expect(watDayKey(new Date("2026-12-21T23:30:00Z"))).toBe("2026-12-22");
  });
});
