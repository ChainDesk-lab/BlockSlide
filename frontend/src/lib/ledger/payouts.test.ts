import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GAME_ADDRESS, GDOLLAR_ADDRESS, TOPICS, addressTopic } from "./config";
import { allEntries, buildFeed } from "./feed";
import { payoutEntries } from "./payouts";
import { totalsRows, weeklySeries } from "./display";
import { emptyLedger, entryKey, type LedgerEntry, type LedgerState } from "./state";
import { totals } from "./view";

const SAFE = "0x53c12c3f238f41a57282579ac659a1741375c773";
const W1 = "0x00c8279d4b7289b386b60b516151ad54c0cb26c7";
const W2 = "0xd8bc8bd910e2d0b260e34bd9cd0870a80e53d247";
const TX = "0x" + "ab".repeat(32);
const BLOCK = 84_000_000;
const G = (n: number) => BigInt(n) * 10n ** 18n;

/** A G$ Transfer from the Safe to `to`, as a receipt log. */
const transfer = (to: string, wei: bigint, logIndex: number) => ({
  address: GDOLLAR_ADDRESS,
  topics: [TOPICS.transfer, addressTopic(SAFE), addressTopic(to)],
  data: "0x" + wei.toString(16).padStart(64, "0"),
  logIndex,
  transactionHash: TX,
});
const receipt = (logs: unknown[], status: "success" | "reverted" = "success") =>
  ({ status, logs, blockNumber: BigInt(BLOCK), transactionHash: TX }) as never;

const entry = (kind: LedgerEntry["kind"], player: string, wei: bigint, logIndex: number): [string, LedgerEntry] =>
  [entryKey(BLOCK, logIndex), { kind, player, wei: wei.toString(), block: BLOCK, tx: TX }];
const stateWith = (entries: Record<string, LedgerEntry>): LedgerState => ({ ...emptyLedger(), checkpointBlock: BLOCK + 100, entries });

describe("matching payouts to their transaction", () => {
  it("counts the transfers to the payout wallet only, under the payout's kind", () => {
    const tx = receipt([transfer(W1, G(281000), 3), transfer(W2, G(113000), 4)]);
    const r = payoutEntries(tx, { kind: "campus", payTo: W1 });
    expect(r.result).toBe("counted");
    expect(r.entries).toEqual([[entryKey(BLOCK, 3), { kind: "campus", player: W1, wei: G(281000).toString(), block: BLOCK, tx: TX, to: W1 }]]);
  });

  it("a feedback or X campaign payout is kind campaign, never earned", () => {
    const r = payoutEntries(receipt([transfer(W1, G(200), 1)]), { kind: "feedback", payTo: W1 });
    expect(r.entries[0][1].kind).toBe("campaign");
  });

  it("a reverted transaction counts nothing; a transaction with no transfer to the wallet is not counted", () => {
    expect(payoutEntries(receipt([transfer(W1, G(5), 1)], "reverted"), { kind: "campus", payTo: W1 }).result).toBe("failed");
    expect(payoutEntries(receipt([transfer(W2, G(5), 1)]), { kind: "campus", payTo: W1 })).toMatchObject({ result: "no_transfer", entries: [] });
  });
});

describe("the feed counts each payout transfer once", () => {
  it("a campus transfer from the prize Safe is not also a race prize", () => {
    // The chain read sees the same Safe transfer as a prize; the matched payout replaces it.
    const state = stateWith({ [entryKey(BLOCK, 3)]: { kind: "prize", player: W1, wei: G(281000).toString(), block: BLOCK, tx: TX } });
    const entries = allEntries(state, [], [], [entry("campus", W1, G(281000), 3)]);
    expect(entries.filter((e) => e.kind === "prize")).toHaveLength(0);
    expect(entries.filter((e) => e.kind === "campus")).toHaveLength(1);
    const t = totals(entries, new Set());
    expect(t.earned).toBe(0n);
    expect(t.campus).toBe(G(281000));
    expect(t.distributed).toBe(G(281000));
  });

  it("total distributed is earned plus campaign and campus payouts; earned leaves those out", () => {
    const entries = allEntries(stateWith({ [entryKey(BLOCK, 1)]: { kind: "reward", player: W2, wei: G(10).toString(), block: BLOCK, tx: TX } }), [], [], [
      entry("campaign", W1, G(5), 2),
      entry("campus", W1, G(3), 3),
    ]);
    const t = totals(entries, new Set());
    expect({ earned: t.earned, campaigns: t.campaigns, campus: t.campus, distributed: t.distributed }).toEqual({
      earned: G(10), campaigns: G(5), campus: G(3), distributed: G(18),
    });
  });

  it("a transfer to the game contract (the Safe topping it up) is never earned", () => {
    const state = stateWith({ [entryKey(BLOCK, 7)]: { kind: "prize", player: GAME_ADDRESS.toLowerCase(), wei: G(1000).toString(), block: BLOCK, tx: TX } });
    const feed = buildFeed(state, allEntries(state, [], []), new Set());
    expect(feed.totals.allTime.earned).toBe("0");
    expect(feed.totals.allTime.distributed).toBe("0");
  });

  it("the weekly series and table carry the two payout lines", () => {
    const state = stateWith({});
    const feed = buildFeed(state, allEntries(state, [], [], [entry("campus", W1, G(281000), 3), entry("campaign", W2, G(40), 4)]), new Set());
    const series = weeklySeries(feed).series;
    expect(series.map((s) => s.name)).toEqual(["Earned", "Campaign payouts", "Campus ambassadors", "Spent", "Withdrawn", "UBI contribution"]);
    expect(Math.max(...series.find((s) => s.name === "Campus ambassadors")!.values)).toBe(281000);
    expect(Math.max(...series.find((s) => s.name === "Campaign payouts")!.values)).toBe(40);
    const rows = totalsRows(feed);
    expect(rows.find((r) => r.label === "Total G$ distributed")?.allTime).toBe("281,040");
  });
});

describe("Stats page wiring", () => {
  it("shows the total distributed tile next to earned", () => {
    const src = readFileSync(join(__dirname, "../../components/stats/GFlows.tsx"), "utf8");
    expect(src).toContain('label="Total G$ distributed"');
    expect(src).toContain("t.allTime.distributed");
  });
});

// Used to keep the totals helper honest about the excluded set.
describe("exclusions", () => {
  it("team wallets are still left out of every total", () => {
    const entries = allEntries(stateWith({}), [], [], [entry("campus", W1, G(9), 3)]);
    expect(totals(entries, new Set([W1])).distributed).toBe(0n);
  });
});
