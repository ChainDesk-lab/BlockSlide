import { describe, expect, it } from "vitest";
import { nextFocusIndex, popupDue, sheetClosable } from "./modalControl";

describe("sheetClosable", () => {
  it("can close at rest and on results", () => {
    for (const stage of ["ready", "done", "rejected", "error"] as const) expect(sheetClosable(stage)).toBe(true);
  });
  it("is locked while a submit is in flight", () => {
    expect(sheetClosable("saving")).toBe(false);
    expect(sheetClosable("confirm-wallet")).toBe(false);
  });
  it("is locked while a claim is signing or claiming, and open once it is done", () => {
    expect(sheetClosable("done", true)).toBe(false);
    expect(sheetClosable("done", false)).toBe(true);
  });
});

describe("nextFocusIndex (focus trap)", () => {
  it("moves forward and wraps from the last control to the first", () => {
    expect(nextFocusIndex(0, 3, false)).toBe(1);
    expect(nextFocusIndex(2, 3, false)).toBe(0);
  });
  it("moves backward and wraps from the first control to the last", () => {
    expect(nextFocusIndex(2, 3, true)).toBe(1);
    expect(nextFocusIndex(0, 3, true)).toBe(2);
  });
  it("brings focus in from outside: first on Tab, last on Shift+Tab", () => {
    expect(nextFocusIndex(-1, 3, false)).toBe(0);
    expect(nextFocusIndex(-1, 3, true)).toBe(2);
  });
  it("has nothing to focus when the dialog has no controls", () => {
    expect(nextFocusIndex(-1, 0, false)).toBe(-1);
  });
});

describe("popupDue (one popup at a time)", () => {
  it("shows the Christmas popup when due and no other modal is open", () => {
    expect(popupDue({ christmasDue: true, sheetOpen: false, journeyOpen: false })).toBe(true);
  });
  it("waits while the game-over modal is open", () => {
    expect(popupDue({ christmasDue: true, sheetOpen: true, journeyOpen: false })).toBe(false);
  });
  it("waits while the journey map is open", () => {
    expect(popupDue({ christmasDue: true, sheetOpen: false, journeyOpen: true })).toBe(false);
  });
  it("is off when not due", () => {
    expect(popupDue({ christmasDue: false, sheetOpen: false, journeyOpen: false })).toBe(false);
  });
});
