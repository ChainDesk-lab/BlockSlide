import { describe, expect, it } from "vitest";
import { readBestAtStart } from "./bestAtStart";

const ADDR = `0x${"11".repeat(20)}` as const;

describe("readBestAtStart", () => {
  it("returns the on-chain best as a number", async () => {
    const client = { readContract: async () => 5736n };
    expect(await readBestAtStart(client, ADDR)).toBe(5736);
  });

  it("returns null when the read fails, so the game shows no badge", async () => {
    const client = { readContract: async () => { throw new Error("rpc down"); } };
    expect(await readBestAtStart(client, ADDR)).toBeNull();
  });

  it("returns null when the read takes too long", async () => {
    const client = { readContract: () => new Promise(() => {}) };
    expect(await readBestAtStart(client, ADDR, 10)).toBeNull();
  });
});
