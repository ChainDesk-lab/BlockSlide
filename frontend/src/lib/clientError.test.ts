import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { sanitizeClientError } from "./clientError";
import { POST } from "../../app/api/client-error/route";

const GOOD = {
  code: "RCP-RECEIPT_TIMEOUT",
  stage: "receipt",
  errorName: "WaitForTransactionReceiptTimeoutError",
  revertReason: null,
  walletType: "magic",
  appVersion: "1a2b3c4",
};

describe("sanitizeClientError", () => {
  it("accepts a well-formed report", () => {
    expect(sanitizeClientError(GOOD)).toEqual(GOOD);
  });
  it("rejects an unknown stage or wallet type", () => {
    expect(sanitizeClientError({ ...GOOD, stage: "drain" })).toBeNull();
    expect(sanitizeClientError({ ...GOOD, walletType: "evil" })).toBeNull();
  });
  it("rejects a code that doesn't look like one of ours", () => {
    expect(sanitizeClientError({ ...GOOD, code: "hello world" })).toBeNull();
  });
  it("clips long free text and drops non-strings", () => {
    const out = sanitizeClientError({ ...GOOD, errorName: "x".repeat(500), revertReason: 42 });
    expect(out?.errorName.length).toBe(60);
    expect(out?.revertReason).toBeNull();
  });
  it("returns null for non-objects", () => {
    expect(sanitizeClientError(null)).toBeNull();
    expect(sanitizeClientError("x")).toBeNull();
  });
});

describe("POST /api/client-error", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { spy = vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { spy.mockRestore(); });

  const req = (body: string) => new Request("https://x.test/api/client-error", { method: "POST", body }) as never;

  it("logs one line for a valid report and returns 204", async () => {
    const res = await POST(req(JSON.stringify(GOOD)));
    expect(res.status).toBe(204);
    expect(spy).toHaveBeenCalledWith("[client-error]", expect.any(String));
  });

  it("never logs a wallet address, even if one is sent", async () => {
    await POST(req(JSON.stringify({ ...GOOD, address: "0x00000000000000000000000000000000000000aa" })));
    const logged = String(spy.mock.calls[0]?.[1] ?? "");
    expect(logged).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(logged).not.toContain("address");
  });

  it("rejects non-JSON and invalid reports with 400 and logs nothing", async () => {
    expect((await POST(req("not json"))).status).toBe(400);
    expect((await POST(req(JSON.stringify({ ...GOOD, stage: "x" })))).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("POST /api/client-error for a gate report", () => {
  it("accepts an expired-run report and logs it without an address", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = JSON.stringify({ code: "GAME-SESSION_EXPIRED", stage: "gate", errorName: "SESSION_EXPIRED", revertReason: null, walletType: "wallet", appVersion: "abc1234" });
    const res = await POST(new Request("https://x.test/api/client-error", { method: "POST", body }) as never);
    expect(res.status).toBe(204);
    expect(String(spy.mock.calls[0]?.[1])).toContain("GAME-SESSION_EXPIRED");
    spy.mockRestore();
  });
});
