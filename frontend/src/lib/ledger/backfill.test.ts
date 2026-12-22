/**
 * The UBI / daily backfill (scan.ts backfillNewKinds) against a fake RPC that serves logs by block range and
 * topic, the way eth_getLogs does. Checks: the cursor reaches the checkpoint, each event lands once, the
 * checkpoint never moves, and a second run adds nothing.
 */
import { describe, expect, it } from "vitest";
import { encodeAbiParameters } from "viem";
import { GAME_ADDRESS, NEW_KINDS_FROM_BLOCK, TOPICS, addressTopic } from "./config";
import { backfillNewKinds, defaultScanOptions } from "./scan";
import { emptyLedger } from "./state";

const G = 10n ** 18n;
const BUYER = "0x00000000000000000000000000000000000a11ce";
const word = (n: bigint) => encodeAbiParameters([{ type: "uint256" }], [n]).slice(2);
const hex = (n: number) => `0x${n.toString(16)}`;

interface Fake { blockNumber: number; logIndex: number; topics: string[]; data: string; transactionHash: string }
const LOGS: Fake[] = [
  // UbiContribution: [itemId, quantity, amountPaid, contribution = 5 G$]
  { blockNumber: NEW_KINDS_FROM_BLOCK + 100, logIndex: 3, topics: [TOPICS.ubi, addressTopic(BUYER), addressTopic("0x" + "00".repeat(19) + "02"), addressTopic("0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1")],
    data: "0x" + word(0n) + word(1n) + word(100n * G) + word(5n * G), transactionHash: "0x" + "11".repeat(32) },
  // DailyRewardsClaimed: [count, amount = 50 G$]
  { blockNumber: NEW_KINDS_FROM_BLOCK + 2_000_000, logIndex: 0, topics: [TOPICS.dailyClaimed, addressTopic(BUYER)], data: "0x" + word(2n) + word(50n * G), transactionHash: "0x" + "22".repeat(32) },
  // Before the backfill starts: not read at all
  { blockNumber: NEW_KINDS_FROM_BLOCK - 10, logIndex: 0, topics: [TOPICS.ubi, addressTopic(BUYER)], data: "0x" + word(0n) + word(1n) + word(1n) + word(9n * G), transactionHash: "0x" + "33".repeat(32) },
];

function fakeClient() {
  let calls = 0;
  return {
    get calls() { return calls; },
    request: async ({ params: [f] }: { params: [{ fromBlock: string; toBlock: string; topics: unknown[] }] }) => {
      calls++;
      const from = parseInt(f.fromBlock, 16), to = parseInt(f.toBlock, 16);
      const wanted = (f.topics[0] as string[]);
      return LOGS.filter((l) => l.blockNumber >= from && l.blockNumber <= to && wanted.includes(l.topics[0]))
        .map((l) => ({ address: GAME_ADDRESS, topics: l.topics, data: l.data, blockNumber: hex(l.blockNumber), logIndex: hex(l.logIndex), transactionHash: l.transactionHash }));
    },
  };
}

describe("backfillNewKinds", () => {
  it("reads from the UBI upgrade block to the checkpoint, once per event, and leaves the checkpoint alone", async () => {
    const s = emptyLedger();
    s.checkpointBlock = NEW_KINDS_FROM_BLOCK + 2_500_000;
    const client = fakeClient();
    const opts = { ...defaultScanOptions(60_000, 10_000), clients: [client as never], repeats: 2 };
    const r = await backfillNewKinds(s, opts);
    expect(r.done).toBe(true);
    expect(s.newKinds?.cursor).toBe(s.checkpointBlock + 1);
    expect(s.checkpointBlock).toBe(NEW_KINDS_FROM_BLOCK + 2_500_000);
    const kinds = Object.values(s.entries).map((e) => [e.kind, e.wei]).sort();
    expect(kinds).toEqual([["daily", (50n * G).toString()], ["ubi", (5n * G).toString()]]); // the pre-upgrade log is never read
    // A second run reads nothing new and adds nothing.
    const again = await backfillNewKinds(s, opts);
    expect(again).toMatchObject({ chunks: 0, added: 0, done: true });
    expect(Object.keys(s.entries)).toHaveLength(2);
  });

  it("stops at the chunk budget and resumes from the cursor", async () => {
    const s = emptyLedger();
    s.checkpointBlock = NEW_KINDS_FROM_BLOCK + 2_500_000;
    const client = fakeClient();
    const opts = { ...defaultScanOptions(60_000, 3), clients: [client as never], repeats: 1 };
    const first = await backfillNewKinds(s, opts);
    expect(first.chunks).toBe(3);
    expect(first.done).toBe(false);
    expect(s.newKinds?.cursor).toBe(NEW_KINDS_FROM_BLOCK + 3 * 5000);
    const rest = await backfillNewKinds(s, { ...opts, maxChunks: 10_000 });
    expect(rest.done).toBe(true);
    expect(Object.keys(s.entries)).toHaveLength(2);
  });
});
