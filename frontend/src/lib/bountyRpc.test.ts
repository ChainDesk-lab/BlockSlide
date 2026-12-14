import { describe, expect, it } from "vitest";
import { DEFAULT_RPC, rpcUrlsFromEnv } from "./bountyRpc";

describe("bounty RPC list", () => {
  it("uses Forno first when nothing is configured", () => {
    expect(rpcUrlsFromEnv(undefined)).toEqual([DEFAULT_RPC]);
    expect(rpcUrlsFromEnv("  ")).toEqual([DEFAULT_RPC]);
  });

  it("puts Forno first even when a node is listed before it, then keeps the listed nodes in order", () => {
    expect(rpcUrlsFromEnv("https://rpc.ankr.com/celo, https://example.org/rpc")).toEqual([
      DEFAULT_RPC, "https://rpc.ankr.com/celo", "https://example.org/rpc",
    ]);
  });

  it("drops duplicates, blanks and anything that isn't an http(s) URL", () => {
    expect(rpcUrlsFromEnv(`${DEFAULT_RPC},,not-a-url, ${DEFAULT_RPC} ,ftp://x`)).toEqual([DEFAULT_RPC]);
  });
});
