import { describe, expect, it } from "vitest";
import { ANCHOR_FALLBACK_MS, anchorScrollPlan } from "./anchorScroll";

const base = { hash: "#daily-rewards", id: "daily-rewards", ready: false, elapsedMs: 0, done: false };

describe("anchorScrollPlan", () => {
  it("does nothing without the matching hash", () => {
    expect(anchorScrollPlan({ ...base, hash: "", ready: true })).toBe("none");
    expect(anchorScrollPlan({ ...base, hash: "#other", ready: true })).toBe("none");
  });

  it("waits while the data is loading (slow load)", () => {
    expect(anchorScrollPlan({ ...base, elapsedMs: 2900 })).toBe("wait");
  });

  it("scrolls once the data is ready", () => {
    expect(anchorScrollPlan({ ...base, ready: true, elapsedMs: 3000 })).toBe("scroll");
  });

  it("scrolls at the fallback time even if the data never arrives", () => {
    expect(anchorScrollPlan({ ...base, elapsedMs: ANCHOR_FALLBACK_MS })).toBe("scroll");
    expect(anchorScrollPlan({ ...base, elapsedMs: ANCHOR_FALLBACK_MS - 1 })).toBe("wait");
  });

  it("never scrolls twice", () => {
    expect(anchorScrollPlan({ ...base, ready: true, done: true })).toBe("none");
  });
});
