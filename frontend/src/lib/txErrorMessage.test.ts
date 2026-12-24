import { describe, expect, it, vi } from "vitest";
// The hook module pulls in the GoodDollar SDK, whose CJS build fails under vitest's ESM loader.
// This test only needs parseContractError, which never calls the SDK.
vi.mock("@goodsdks/citizen-sdk", () => ({ triggerFaucet: () => undefined }));
const { parseContractError } = await import("../hooks/useGameSession");
import { RPC_REJECTED_MESSAGE, SUBMIT_FAILED_MESSAGE, isRpcRejection, playerMessageFor, redactDetail, rpcHostOf } from "./txErrorMessage";
import { sanitizeClientError } from "./clientError";

// The exact message a player reported, as viem 2.53.1 formats an HTTP 400 from the RPC.
const REPORTED = "An internal error was received.\n\nDetails: Non-200 status code: '400'\n\nVersion: viem@2.53.1";
// What forno returned for the same broadcast (eth_sendRawTransaction, HTTP 400).
const FORNO_BODY = '{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"rlp: value size exceeds available input length"}}';
// A signed EIP-1559 transaction, long hex that must never reach the details.
const SIGNED_TX = "0x02f8" + "ab".repeat(120);

describe("submit error messages", () => {
  it("maps the reported viem 400 to the clear player line, not the raw text", () => {
    const msg = parseContractError(new Error(REPORTED));
    expect(msg).toBe(RPC_REJECTED_MESSAGE);
    expect(msg).toBe("Your wallet's network rejected the transaction. Try again, or switch wallet network to Celo.");
    expect(msg).not.toContain("viem");
    expect(msg).not.toContain("Non-200");
  });

  it("treats the forno and ankr broadcast rejections as RPC rejections", () => {
    expect(isRpcRejection(FORNO_BODY)).toBe(true);
    expect(isRpcRejection("failed to decode signed transaction")).toBe(true);
    expect(playerMessageFor(FORNO_BODY)).toBe(RPC_REJECTED_MESSAGE);
  });

  it("gives the 400 line even when the wallet text mentions a network", () => {
    const msg = parseContractError(new Error(`${REPORTED} network: chain mismatch`));
    expect(msg).toBe(RPC_REJECTED_MESSAGE);
  });

  it("explains insufficient funds, nonce and gas price changes without raw text", () => {
    expect(playerMessageFor("insufficient funds for gas * price + value: have 0 want 72750000000000000")).toMatch(/CELO/);
    expect(playerMessageFor("nonce too low")).toMatch(/pending/);
    expect(playerMessageFor("max fee per gas less than block base fee")).toBe("Gas price changed while sending. Try again.");
    expect(playerMessageFor("something unrelated")).toBeNull();
  });

  it("falls back to a generic line, never the raw message", () => {
    const msg = parseContractError(new Error("something unrelated happened 0xdeadbeef"));
    expect(msg).toBe(SUBMIT_FAILED_MESSAGE);
    expect(msg).not.toContain("0xdeadbeef");
  });

  it("keeps existing specific branches (user rejection)", () => {
    expect(parseContractError(new Error("User rejected the request."))).toBe("You rejected the transaction.");
  });
});

describe("redactDetail", () => {
  it("masks long hex such as a signed transaction and clips the result", () => {
    const detail = redactDetail(`rlp failed for ${SIGNED_TX} ${"x".repeat(300)}`);
    expect(detail).not.toContain("ab".repeat(20));
    expect(detail).toContain("0x…");
    expect(detail.length).toBeLessThanOrEqual(160);
  });

  it("keeps short hex and normal words readable", () => {
    expect(redactDetail("Non-200 status code: '400'")).toBe("Non-200 status code: '400'");
    expect(redactDetail("nonce 0x1f too low")).toBe("nonce 0x1f too low");
  });

  it("reduces the forno body to a short, readable detail", () => {
    expect(redactDetail(FORNO_BODY)).toContain("rlp: value size exceeds available input length");
  });
});

describe("client error report with detail", () => {
  it("accepts a redacted detail from Report problem", () => {
    const r = sanitizeClientError({ code: "SEND-HTTP_400", stage: "send", walletType: "wallet", errorName: "HttpRequestError", detail: redactDetail(REPORTED), reported: true, appVersion: "x" });
    expect(r?.detail).toBe("An internal error was received. Details: Non-200 status code: '400' Version: viem@2.53.1");
    expect(r?.reported).toBe(true);
  });

  it("automatic reports carry no detail", () => {
    const r = sanitizeClientError({ code: "SEND-HTTP_400", stage: "send", walletType: "wallet", errorName: "HttpRequestError" });
    expect(r).not.toHaveProperty("detail");
    expect(r).not.toHaveProperty("reported");
  });

  it("clips an oversized detail", () => {
    const r = sanitizeClientError({ code: "SEND-HTTP_400", stage: "send", walletType: "wallet", errorName: "E", detail: "y".repeat(1000) });
    expect(r?.detail?.length).toBe(160);
  });
});

describe("wallet context on reports", () => {
  it("rpcHostOf returns only the host of the endpoint that returned the 400", async () => {
    const { HttpRequestError } = await import("viem");
    const err = new HttpRequestError({ body: { jsonrpc: "2.0" }, url: "https://forno.celo.org/?key=SECRET", status: 400, details: "Non-200 status code: '400'" });
    expect(rpcHostOf(err)).toBe("forno.celo.org");
    expect(rpcHostOf(new Error("plain"))).toBeNull();
  });

  it("keeps a valid address, connector, chainId and host on the report", () => {
    const r = sanitizeClientError({ code: "SEND-HTTP_400", stage: "send", walletType: "wallet", errorName: "E", walletAddress: "0xa5581dd877267ac4f2e962ba8e40d7cb624e7a0c", walletConnector: "io.metamask", chainId: 42220, rpcHost: "rpc.ankr.com" });
    expect(r).toMatchObject({ walletAddress: "0xa5581dd877267ac4f2e962ba8e40d7cb624e7a0c", walletConnector: "io.metamask", chainId: 42220, rpcHost: "rpc.ankr.com" });
  });

  it("drops malformed context instead of logging it", () => {
    const r = sanitizeClientError({ code: "SEND-HTTP_400", stage: "send", walletType: "wallet", errorName: "E", walletAddress: "0xnothex", walletConnector: "bad<script>", chainId: 1.5, rpcHost: "evil.com/path?k=1" });
    expect(r).not.toHaveProperty("walletAddress");
    expect(r).not.toHaveProperty("walletConnector");
    expect(r).not.toHaveProperty("chainId");
    expect(r).not.toHaveProperty("rpcHost");
  });
});
