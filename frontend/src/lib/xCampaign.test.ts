import { describe, expect, it } from "vitest";
import { X_CAMPAIGN } from "../config/campaigns";
import { countedEntries, maxApprovals, parsePostUrl, sniffImage, xCampaignOpen, xMessage } from "./xCampaign";

describe("pool", () => {
  it("50 approvals from 5,000 G$ at 100 each; rejected entries don't count", () => {
    expect(maxApprovals(X_CAMPAIGN)).toBe(50);
    expect(countedEntries(["pending", "approved", "rejected", "approved"])).toBe(3);
  });
  it("window: start inclusive, end exclusive", () => {
    expect(xCampaignOpen(X_CAMPAIGN, Date.parse(X_CAMPAIGN.startsAt))).toBe(true);
    expect(xCampaignOpen(X_CAMPAIGN, Date.parse(X_CAMPAIGN.endsAt))).toBe(false);
  });
});

describe("post links", () => {
  it("accepts x.com and twitter.com post links and returns the canonical form", () => {
    expect(parsePostUrl("https://x.com/Olivia_1/status/1234567890123")).toEqual({ ok: true, statusId: "1234567890123", url: "https://x.com/Olivia_1/status/1234567890123" });
    expect(parsePostUrl("  https://twitter.com/a/status/99999/  ")).toMatchObject({ ok: true, statusId: "99999" });
    expect(parsePostUrl("https://www.x.com/a/status/12345?s=20")).toMatchObject({ ok: true, url: "https://x.com/a/status/12345" });
  });
  it("rejects other sites, http, profiles and non-post paths", () => {
    for (const bad of ["https://example.com/a/status/12345", "http://x.com/a/status/12345", "https://x.com/a", "https://x.com/a/status/abc", "https://x.com/a/status/1234", "not a url", "", undefined]) {
      expect(parsePostUrl(bad).ok, String(bad)).toBe(false);
    }
  });
  it("rejects a lookalike host", () => {
    expect(parsePostUrl("https://x.com.evil.example/a/status/12345").ok).toBe(false);
  });
});

describe("screenshots", () => {
  it("recognises PNG and JPEG by their bytes, whatever the file says", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0]);
    expect(sniffImage(png)).toEqual({ ext: "png", mime: "image/png" });
    expect(sniffImage(jpg)).toEqual({ ext: "jpg", mime: "image/jpeg" });
    expect(sniffImage(new TextEncoder().encode("<html>"))).toBeNull();
    expect(sniffImage(new Uint8Array([0x89, 0x50]))).toBeNull();
  });
});

describe("message", () => {
  it("binds the wallet and the time", () => {
    expect(xMessage("0xABC", "2026-12-23T12:00:00.000Z")).toBe("BlockSlide: X campaign\nWallet: 0xabc\nIssued: 2026-12-23T12:00:00.000Z");
  });
});
