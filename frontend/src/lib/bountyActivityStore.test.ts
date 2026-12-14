/**
 * The daily leaderboard's stored scan: the v2 key, and that a saved v1 scan is never resumed. The chain
 * here is a fake that returns no logs, so anything the scan reports must have come from the store.
 */
import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { bountyActivity, storeKey, STORE_VERSION, encodeActivity } from "./bountyActivityChain";
import type { ActivityEntry } from "./bountyActivity";
import type { ScanStore } from "./bountyEligibilityChain";

const FROM = 85_086_042n;
const TO = 85_091_041n; // one 5,000-block chunk
const GAME_WALLET = `0x${"ab".repeat(20)}`;

function emptyChain(calls: { n: number }): PublicClient {
  return {
    request: async ({ method }: { method: string }) => {
      if (method !== "eth_getLogs") throw new Error(`unexpected ${method}`);
      calls.n += 1;
      return [];
    },
  } as unknown as PublicClient;
}

function memoryStore(): ScanStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, load: async (k: string) => data.get(k) ?? null, save: async (k: string, v: string) => { data.set(k, v); } } as never;
}

describe("the stored bounty scan", () => {
  it("is keyed by a v2 version, so an older (v1) save is never read", () => {
    expect(STORE_VERSION).toBe("v2");
    expect(storeKey("bounty-5", FROM)).toBe(`bounty:activity-scan:v2:bounty-5:${FROM}`);
    expect(storeKey("bounty-5", FROM)).not.toBe(`bounty:activity-scan:v1:bounty-5:${FROM}`);
  });

  it("ignores a v1 save that claims the whole window: the scan reads the chain instead", async () => {
    const stale: ActivityEntry = { block: FROM, player: GAME_WALLET, kind: "score", amount: 0n, tx: `0x${"11".repeat(32)}` };
    const store = memoryStore();
    store.data.set(`bounty:activity-scan:v1:bounty-5:${FROM}`, encodeActivity({
      fromBlock: FROM, scannedTo: TO, seen: new Map([[`${FROM}:0`, stale]]),
    }));
    const calls = { n: 0 };
    const scan = await bountyActivity(emptyChain(calls), "bounty-5", FROM, TO, store);
    expect(calls.n).toBeGreaterThan(0); // it read the chain
    expect(scan.entries).toEqual([]); // and did not take the v1 entry
    expect(scan.complete).toBe(true);
    expect(store.data.has(storeKey("bounty-5", FROM))).toBe(true); // progress saved under v2
  });
});
