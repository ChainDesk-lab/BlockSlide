import { describe, expect, it } from "vitest";
import { hasUnsavedGame, unsavedGuardCopy } from "./unsavedGuard";

describe("unsaved-game guard", () => {
  it("only an ended game whose score is still waiting counts as unsaved", () => {
    expect(hasUnsavedGame(true, "ready")).toBe(true);
    expect(hasUnsavedGame(true, "rejected")).toBe(true);
    expect(hasUnsavedGame(true, "error")).toBe(true);
    expect(hasUnsavedGame(true, "saving")).toBe(false);
    expect(hasUnsavedGame(true, "confirm-wallet")).toBe(false);
    expect(hasUnsavedGame(true, "done")).toBe(false);
    expect(hasUnsavedGame(false, "ready")).toBe(false);
    expect(hasUnsavedGame(true, null)).toBe(false);
  });

  it("copy and buttons match the spec", () => {
    expect(unsavedGuardCopy(25)).toEqual({
      body: "Your last game isn't saved. It won't count toward your 25 G$.",
      submit: "Submit it",
      discard: "Discard",
    });
  });
});
