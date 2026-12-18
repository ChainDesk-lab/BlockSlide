import { describe, expect, it } from "vitest";
import { gateReport } from "./gateReport";
import { sanitizeClientError } from "./clientError";

describe("gateReport", () => {
  it("is a valid client error report with stage gate and the reason as its code", () => {
    const r = gateReport({ key: "SESSION_EXPIRED", walletType: "wallet", appVersion: "abc1234" });
    expect(r).toEqual({
      code: "GAME-SESSION_EXPIRED",
      stage: "gate",
      errorName: "SESSION_EXPIRED",
      revertReason: null,
      walletType: "wallet",
      appVersion: "abc1234",
    });
    expect(sanitizeClientError(r)).toEqual(r);
  });
  it("carries no wallet address, even by accident of field names", () => {
    const r = gateReport({ key: "INVALID_SEED", walletType: "magic", appVersion: "x" });
    expect(JSON.stringify(r)).not.toMatch(/0x[0-9a-fA-F]{40}/);
    expect(Object.keys(r)).not.toContain("address");
  });
});

describe("sanitizeClientError with gate reports", () => {
  it("accepts the gate stage and the 4-letter GAME prefix", () => {
    expect(sanitizeClientError({ code: "GAME-OPEN_IN_OTHER_TAB", stage: "gate", errorName: "x", revertReason: null, walletType: "wallet", appVersion: "y" })).not.toBeNull();
  });
  it("still rejects an unknown prefix shape", () => {
    expect(sanitizeClientError({ code: "toolong-X", stage: "gate", errorName: "x", revertReason: null, walletType: "wallet", appVersion: "y" })).toBeNull();
  });
});
