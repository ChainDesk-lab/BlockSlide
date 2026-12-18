import { describe, expect, it } from "vitest";
import { overrideAllowed } from "../../testOverride.mjs";
import { testAgeOverrideSecs } from "./sessionExpiry";

describe("overrideAllowed (build-time flag)", () => {
  it("is off on Vercel production, so the param is ignored in production builds", () => {
    expect(overrideAllowed({ VERCEL_ENV: "production", NODE_ENV: "production" })).toBe("");
  });
  it("is on for Vercel preview", () => {
    expect(overrideAllowed({ VERCEL_ENV: "preview", NODE_ENV: "production" })).toBe("1");
  });
  it("is on for local dev, and off for a local production build", () => {
    expect(overrideAllowed({ NODE_ENV: "development" })).toBe("1");
    expect(overrideAllowed({ NODE_ENV: "production" })).toBe("");
  });
});

describe("testAgeOverrideSecs", () => {
  it("ignores ?sessionAgeMin when the build does not allow it, including production", () => {
    expect(testAgeOverrideSecs("?sessionAgeMin=106", "")).toBeNull();
    expect(testAgeOverrideSecs("?sessionAgeMin=106", undefined)).toBeNull();
  });
  it("turns minutes into seconds when allowed", () => {
    expect(testAgeOverrideSecs("?sessionAgeMin=106", "1")).toBe(106 * 60);
    expect(testAgeOverrideSecs("?x=1&sessionAgeMin=95", "1")).toBe(95 * 60);
  });
  it("rejects missing, empty, non-numeric and out-of-range values", () => {
    expect(testAgeOverrideSecs("", "1")).toBeNull();
    expect(testAgeOverrideSecs("?sessionAgeMin=", "1")).toBeNull();
    expect(testAgeOverrideSecs("?sessionAgeMin=abc", "1")).toBeNull();
    expect(testAgeOverrideSecs("?sessionAgeMin=-5", "1")).toBeNull();
    expect(testAgeOverrideSecs("?sessionAgeMin=999", "1")).toBeNull();
  });
});
