import { describe, expect, it } from "vitest";
import { MOVE_PAUSE_MS, TOAST_DEFAULT_MS, visibleToast } from "./toastQueue";

describe("toast queue", () => {
  it("shows one toast at a time, oldest first", () => {
    const q = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(visibleToast(q, false)?.id).toBe("a");
    expect(visibleToast([], false)).toBeNull();
  });

  it("holds everything back while notifications are gated", () => {
    expect(visibleToast([{ id: "a" }], true)).toBeNull();
  });

  it("uses 8 s by default and waits 3 s after a move", () => {
    expect(TOAST_DEFAULT_MS).toBe(8000);
    expect(MOVE_PAUSE_MS).toBe(3000);
  });
});
