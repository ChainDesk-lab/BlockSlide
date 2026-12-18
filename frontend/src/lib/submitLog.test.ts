import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The submit log is Preview/dev only: with the flag off (production builds), nothing is recorded.
describe("submit debug log", () => {
  const original = process.env.NEXT_PUBLIC_SUBMIT_DEBUG;
  beforeEach(() => { vi.resetModules(); });
  afterEach(() => { process.env.NEXT_PUBLIC_SUBMIT_DEBUG = original; });

  it("records stage transitions when the flag is on", async () => {
    process.env.NEXT_PUBLIC_SUBMIT_DEBUG = "1";
    const log = await import("./submitLog");
    log.logSubmit("hook", "sent (wallet returned hash)");
    expect(log.submitLogSnapshot().map((e) => e.event)).toEqual(["sent (wallet returned hash)"]);
  });

  it("records nothing when the flag is off (production)", async () => {
    process.env.NEXT_PUBLIC_SUBMIT_DEBUG = "";
    const log = await import("./submitLog");
    log.logSubmit("hook", "sent (wallet returned hash)");
    expect(log.submitDebugEnabled()).toBe(false);
    expect(log.submitLogSnapshot()).toEqual([]);
  });

  it("keeps the snapshot reference stable between logs (useSyncExternalStore requires it)", async () => {
    process.env.NEXT_PUBLIC_SUBMIT_DEBUG = "1";
    const log = await import("./submitLog");
    const before = log.submitLogSnapshot();
    expect(log.submitLogSnapshot()).toBe(before);
    log.logSubmit("app", "x");
    expect(log.submitLogSnapshot()).not.toBe(before);
  });

  it("the build turns the flag off only for VERCEL_ENV=production (Preview builds keep it on)", () => {
    const cfg = readFileSync(join(__dirname, "..", "..", "next.config.mjs"), "utf8");
    expect(cfg).toMatch(/NEXT_PUBLIC_SUBMIT_DEBUG: process\.env\.VERCEL_ENV === "production" \? "" : "1"/);
    expect(cfg).not.toMatch(/NEXT_PUBLIC_SUBMIT_DEBUG:[^\n]*NODE_ENV/);
  });
});
