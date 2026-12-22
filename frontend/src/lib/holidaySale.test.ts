import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HOLIDAY_SALE_ENABLED, HOLIDAY_SALE_TITLE } from "./holidaySale";

const shop = readFileSync(join(__dirname, "../components/Shop.tsx"), "utf8");

describe("Holiday Sale banner", () => {
  it("is off unless the build sets NEXT_PUBLIC_HOLIDAY_SALE=true", () => {
    expect(HOLIDAY_SALE_ENABLED).toBe(process.env.NEXT_PUBLIC_HOLIDAY_SALE === "true");
  });

  it("reads the exact sale title", () => {
    expect(HOLIDAY_SALE_TITLE).toBe("Holiday Sale, 50% off until 2 Jan");
  });

  it("the Shop renders the banner only behind the flag, and only as a status notice", () => {
    expect(shop).toMatch(/\{HOLIDAY_SALE_ENABLED && \(\s*<Notice tone="success" className="shop2__sale" title=\{HOLIDAY_SALE_TITLE\} role="status">/);
  });

  it("the copy has no emoji", () => {
    expect(/\p{Extended_Pictographic}/u.test(HOLIDAY_SALE_TITLE)).toBe(false);
  });
});
