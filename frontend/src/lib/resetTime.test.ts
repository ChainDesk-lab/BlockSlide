import { describe, expect, it } from "vitest";
import { resetTimeLabel } from "./resetTime";

describe("resetTimeLabel", () => {
  const winter = new Date("2026-12-21T15:30:00Z");
  it("shows 00:00 UTC in the player's timezone", () => {
    expect(resetTimeLabel(winter, "Africa/Lagos", "en-US")).toBe("1:00 AM GMT+1 (00:00 UTC)");
    expect(resetTimeLabel(winter, "America/New_York", "en-US")).toBe("7:00 PM EST (00:00 UTC)");
  });
  it("uses the UTC date of `now`, so the label is the same at any hour of that UTC day", () => {
    expect(resetTimeLabel(new Date("2026-12-21T00:10:00Z"), "UTC", "en-US")).toBe("12:00 AM UTC (00:00 UTC)");
    expect(resetTimeLabel(new Date("2026-12-21T23:59:00Z"), "UTC", "en-US")).toBe("12:00 AM UTC (00:00 UTC)");
  });
});
