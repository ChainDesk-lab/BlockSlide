import { beforeEach, describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { G_DOLLAR_ADDRESS } from "./constants";
import { PRIZE_WALLET, PRIZE_WALLET_FROM_BLOCK } from "../config/prizePayouts";
import { ADMIN_WALLETS } from "../config/admins";
import { TRANSFER_TOPIC, addPrizeLogs, prizeTotals, resetPrizeScan, scanPrizes, type PrizeEntry, type PrizeLog } from "./prizeScan";
import { paidToPlayers } from "./prizeDisplay";

const G = 10n ** 18n;
const topic = (a: string) => `0x${a.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;
const WINNER_A = "0x00000000000000000000000000000000000000a1";
const WINNER_B = "0x00000000000000000000000000000000000000b2";
const TEAM = ADMIN_WALLETS[0];

let nextIndex = 0;
function transfer(block: bigint, from: string, to: string, amountG: bigint, extra: Partial<PrizeLog> = {}): PrizeLog {
  return {
    address: G_DOLLAR_ADDRESS,
    topics: [TRANSFER_TOPIC, topic(from), topic(to)],
    data: `0x${(amountG * G).toString(16)}`,
    blockNumber: `0x${block.toString(16)}`,
    logIndex: `0x${(nextIndex++).toString(16)}`,
    ...extra,
  };
}

describe("addPrizeLogs", () => {
  it("counts G$ sent from the prize wallet to players, once each", () => {
    const seen = new Map<string, PrizeEntry>();
    const a = transfer(100n, PRIZE_WALLET, WINNER_A, 87_413n);
    const b = transfer(100n, PRIZE_WALLET, WINNER_B, 61_189n);
    addPrizeLogs(seen, [a, b, a]); // a repeated read returns the same log again
    const t = prizeTotals(seen);
    expect(t.transfers).toBe(2);
    expect(t.totalWei).toBe(148_602n * G);
    expect(t.byWallet.get(WINNER_A)).toBe(87_413n * G);
  });

  it("ignores team wallets, other senders, other tokens and removed logs", () => {
    const seen = new Map<string, PrizeEntry>();
    addPrizeLogs(seen, [
      transfer(1n, PRIZE_WALLET, TEAM, 2n),
      transfer(1n, PRIZE_WALLET, PRIZE_WALLET, 5n),
      transfer(1n, TEAM, WINNER_A, 9n),
      transfer(1n, PRIZE_WALLET, WINNER_A, 9n, { address: "0x0000000000000000000000000000000000000bad" }),
      transfer(1n, PRIZE_WALLET, WINNER_A, 9n, { removed: true }),
      transfer(1n, PRIZE_WALLET, WINNER_A, 9n, { blockNumber: null }),
    ]);
    expect(seen.size).toBe(0);
  });
});

function fakeClient(head: bigint, logs: PrizeLog[], failFrom?: bigint) {
  const calls: Array<[bigint, bigint]> = [];
  const client = {
    getBlockNumber: async () => head,
    request: async ({ params }: { params: [{ fromBlock: string; toBlock: string }] }) => {
      const from = BigInt(params[0].fromBlock), to = BigInt(params[0].toBlock);
      calls.push([from, to]);
      if (failFrom !== undefined && from >= failFrom) throw new Error("rpc down");
      return logs.filter((l) => { const b = BigInt(l.blockNumber!); return b >= from && b <= to; });
    },
  };
  return { client: client as unknown as PublicClient, calls };
}

describe("scanPrizes", () => {
  beforeEach(() => resetPrizeScan());
  const start = PRIZE_WALLET_FROM_BLOCK;

  it("reads every block from the prize wallet's first block to the head", async () => {
    const head = start + 12_000n;
    const { client, calls } = fakeClient(head, [
      transfer(start + 10n, PRIZE_WALLET, WINNER_A, 43_706n),
      transfer(head, PRIZE_WALLET, WINNER_B, 100n),
    ]);
    const scan = await scanPrizes(client);
    expect(scan.complete).toBe(true);
    expect(scan.totalWei).toBe(43_806n * G);
    expect(calls.some(([f]) => f === start)).toBe(true);
    expect(calls.some(([, t]) => t === head)).toBe(true);
  });

  it("stops at a failed chunk, reports incomplete, and never skips it", async () => {
    const head = start + 20_000n;
    const failAt = start + 10_000n;
    const { client } = fakeClient(head, [transfer(start + 15_000n, PRIZE_WALLET, WINNER_A, 1n)], failAt);
    const scan = await scanPrizes(client);
    expect(scan.complete).toBe(false);
    expect(scan.scannedTo < failAt).toBe(true);
    expect(scan.totalWei).toBe(0n);
  });

  it("continues from saved progress instead of starting over", async () => {
    const saved = new Map<string, string>();
    const store = { load: async (k: string) => saved.get(k) ?? null, save: async (k: string, v: string) => { saved.set(k, v); } };
    const head = start + 6_000n;
    await scanPrizes(fakeClient(head, [transfer(start + 1n, PRIZE_WALLET, WINNER_A, 10n)]).client, store);
    resetPrizeScan(); // a new server instance with nothing in memory
    const later = fakeClient(head + 5_000n, [transfer(head + 100n, PRIZE_WALLET, WINNER_B, 5n)]);
    const scan = await scanPrizes(later.client, store);
    expect(scan.complete).toBe(true);
    expect(scan.totalWei).toBe(15n * G);
    expect(later.calls.every(([f]) => f > head)).toBe(true);
  });
});

describe("paidToPlayers", () => {
  const feed = { complete: true, onChain: { totalWei: (192_308n * G).toString(), transfers: 3, winners: 3 }, offChain: { usd: 75 } };

  it("adds the prize total to the milestone total once it has been read in full", () => {
    expect(paidToPlayers(865, 95, { data: feed, loading: false, unavailable: false })).toEqual({
      value: "193,173",
      sub: "865 G$ in 95 milestone rewards · 192,308 G$ in bounty prizes · $75 paid in naira for Bounties 1–3",
    });
  });

  it("shows only the milestone total, and says why, while prizes are unknown", () => {
    expect(paidToPlayers(865, 95, { loading: true, unavailable: false }).value).toBe("865");
    expect(paidToPlayers(865, 95, { loading: false, unavailable: true }).sub).toContain("bounty prizes can't be read right now");
  });
});
