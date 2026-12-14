/**
 * The daily leaderboard's stored scan: the v2 key, and that a saved v1 scan is never resumed. The chain
 * here is a fake that returns no logs, so anything the scan reports must have come from the store.
 */
import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { bountyActivity, storeKey, STORE_VERSION, encodeActivity, decodeActivity } from "./bountyActivityChain";
import { summarize, dailyBoard, type ActivityEntry } from "./bountyActivity";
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

describe("a saved v1 scan is bucketed by real block boundaries", () => {
  // Real boundaries for Bounty 5 (first block at or after each day start; null = not reached yet).
  const BOUNDS = [85_086_042n, 85_172_442n, 85_258_842n, 85_345_242n, null, null] as (bigint | null)[];
  const PLAYER = `0x${"cd".repeat(20)}`;
  // v1 wire format: [key, block, player, kind (0 score, 1 xp, 2 purchase), amount, tx]
  const v1Blob = (entries: [string, string, string, number, string, string][]) =>
    JSON.stringify({ v: 1, fromBlock: FROM.toString(), scannedTo: "85333784", entries });

  it("a v1 score and XP entry from day 3 count on day 3, not day 1", () => {
    const blob = v1Blob([
      ["85260000:0", "85260000", PLAYER, 0, "0", `0x${"aa".repeat(32)}`],
      ["85260000:1", "85260000", PLAYER, 1, "500", `0x${"aa".repeat(32)}`],
    ]);
    const saved = decodeActivity(blob, FROM);
    expect(saved).not.toBeNull();
    const players = summarize(saved!.seen.values(), BOUNDS);
    const p = players.get(PLAYER)!;
    expect(p.playDays).toEqual([3]);
    expect(p.xpByDay).toEqual([0n, 0n, 500n, 0n, 0n]);
    expect(dailyBoard([...players.values()], 3).map((r) => r.id)).toEqual([PLAYER]);
    expect(dailyBoard([...players.values()], 1)).toEqual([]);
  });

  it("each v1 entry lands on the day its block falls in (day 1 start, day 2 start, day 3 start)", () => {
    const blob = v1Blob([
      ["85086042:0", "85086042", PLAYER, 1, "10", `0x${"01".repeat(32)}`],
      ["85172442:0", "85172442", PLAYER, 1, "20", `0x${"02".repeat(32)}`],
      ["85258842:0", "85258842", PLAYER, 1, "30", `0x${"03".repeat(32)}`],
    ]);
    const players = summarize(decodeActivity(blob, FROM)!.seen.values(), BOUNDS);
    expect(players.get(PLAYER)!.xpByDay.slice(0, 3)).toEqual([10n, 20n, 30n]);
  });
});

describe("a failed saved-scan read fails the request", () => {
  it("rejects instead of counting from this instance's memory alone", async () => {
    const store = { load: async () => { throw new Error("redis down"); }, save: async () => {} } as unknown as ScanStore;
    const calls = { n: 0 };
    await expect(bountyActivity(emptyChain(calls), "bounty-5-read-fail", FROM, TO, store)).rejects.toThrow("redis down");
    expect(calls.n).toBe(0); // it did not go on to count from the chain
  });
});
