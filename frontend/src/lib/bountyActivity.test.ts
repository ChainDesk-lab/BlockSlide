import { describe, expect, it, beforeEach } from "vitest";
import type { PublicClient } from "viem";
import { bounties, isTeamWallet, TEAM_WALLETS } from "../config/bounties";
import { scheduleProblems } from "./bountySchedule";
import { clearBlockCache } from "./blockResolver";
import {
  ACTIVITY_TOPICS, SCORE_SUBMITTED_TOPIC, XP_EARNED_TOPIC, addActivityLogs, currentRun, dailyBoard, dayAt, dayOfBlock, dayStarts,
  equalShare, longestRun, summarize, type ActivityEntry, type ActivityLog,
} from "./bountyActivity";
import { PURCHASE_TOPICS } from "./bountyEligibility";
import { boundaryBlocks, decodeActivity, encodeActivity, resetActivityCaches } from "./bountyActivityChain";
import { GAME2048_ADDRESS } from "./constants";

const B5 = bounties.find((b) => b.id === "bounty-5")!;
const STARTS = dayStarts(B5.startTime, B5.endTime, B5.dayHours ?? 24);
const WAT = (iso: string) => Date.parse(`${iso}+01:00`); // "2026-12-11T12:00:00" WAT → ms

/** A fake chain: block n is stamped `genesis + n * spacing` seconds. */
function fakeChain(genesisSec: number, spacingSec: number, headSec: number) {
  const head = BigInt(Math.floor((headSec - genesisSec) / spacingSec));
  const block = (n: bigint) => ({ number: n, timestamp: BigInt(genesisSec) + n * BigInt(spacingSec) });
  const client = {
    getBlock: async (args?: { blockNumber?: bigint }) => {
      const n = args?.blockNumber ?? head;
      if (n > head) throw new Error("no such block");
      return block(n);
    },
  } as unknown as PublicClient;
  const blockAt = (ms: number) => BigInt(Math.ceil((ms / 1000 - genesisSec) / spacingSec)); // first block at or after
  return { client, head, blockAt };
}

const pad = (v: bigint | number) => BigInt(v).toString(16).padStart(64, "0");
const topicFor = (addr: string) => `0x${"0".repeat(24)}${addr.slice(2).toLowerCase()}`;
let logIndex = 0;
const log = (topic: string, player: string, block: bigint, data: string, tx = `0x${(++logIndex).toString(16).padStart(64, "0")}`): ActivityLog => ({
  address: GAME2048_ADDRESS, topics: [topic, topicFor(player)], data, blockNumber: block, logIndex: logIndex++, transactionHash: tx,
});
const game = (player: string, block: bigint) => log(SCORE_SUBMITTED_TOPIC, player, block, `0x${pad(2048)}${pad(11)}`);
const xp = (player: string, block: bigint, amount: number) => log(XP_EARNED_TOPIC, player, block, `0x${pad(amount)}${pad(amount)}`);
const buy = (player: string, block: bigint, price: bigint, tx?: string) => log(PURCHASE_TOPICS[0], player, block, `0x${pad(1)}${pad(price)}`, tx);

const A = "0x00000000000000000000000000000000000000aa";
const C = "0x00000000000000000000000000000000000000cc";

describe("Bounty 5 settings", () => {
  it("runs Thu 11 Dec 12:00 WAT to Tue 16 Dec 12:00 WAT (exclusive), shown as ending 11:59 WAT, in five noon-to-noon days", () => {
    expect(B5.title).toBe("BlockSlide December Bounty");
    expect(Date.parse(B5.startTime)).toBe(WAT("2026-12-11T12:00:00"));
    expect(Date.parse(B5.endTime)).toBe(WAT("2026-12-16T12:00:00"));
    expect(Date.parse(B5.displayEndTime!)).toBe(WAT("2026-12-16T11:59:00"));
    expect(STARTS.map((t) => new Date(t).toISOString())).toEqual([
      "2026-12-11T11:00:00.000Z", "2026-12-12T11:00:00.000Z", "2026-12-13T11:00:00.000Z",
      "2026-12-14T11:00:00.000Z", "2026-12-15T11:00:00.000Z", "2026-12-16T11:00:00.000Z",
    ]);
    expect(B5.exactWindow).toBe(true);
    expect(B5.excludeTeam).toBe(true);
    expect(B5.verifiedAtEnd).toBe(true);
    expect(B5.rules?.goodDollarVerified).toBe(true);
    // Fixed G$ prizes (no dollar amounts): 165,000 + 50,000 + 45,000 = 260,000 G$.
    expect(B5.prizeTable?.map((p) => p.g)).toEqual([70_000, 45_000, 25_000, 15_000, 10_000]);
    expect(B5.prizeTable?.every((p) => p.usd === undefined)).toBe(true);
    expect(B5.categories).toMatchObject({ shoppers: { minPurchases: 15, poolG: 50_000 }, dailyPlayers: { consecutiveDays: 4, poolG: 45_000 }, dailyLeaderboard: true });
    const total = B5.prizeTable!.reduce((s, p) => s + (p.g ?? 0), 0) + B5.categories!.shoppers!.poolG + B5.categories!.dailyPlayers!.poolG;
    expect(total).toBe(260_000);
    expect(B5.prizes).toBe("260,000 G$");
    expect(scheduleProblems(bounties)).toEqual([]);
  });

  it("excludes every team and admin wallet, whatever the letter case", () => {
    expect(TEAM_WALLETS.some((w) => w.startsWith("0xcb6f") && w.endsWith("1838"))).toBe(true);
    expect(TEAM_WALLETS.some((w) => w.startsWith("0x6816") && w.endsWith("e112"))).toBe(true);
    for (const w of TEAM_WALLETS) {
      expect(isTeamWallet(w)).toBe(true);
      expect(isTeamWallet(w.toUpperCase().replace("0X", "0x"))).toBe(true);
    }
    expect(isTeamWallet(A)).toBe(false);
  });
});

describe("bounty days (noon to noon WAT)", () => {
  it("dayAt: 11:59:59 WAT belongs to the earlier day, 12:00:00 to the next; the end is exclusive", () => {
    expect(dayAt(STARTS, WAT("2026-12-11T11:59:59"))).toBeNull();
    expect(dayAt(STARTS, WAT("2026-12-11T12:00:00"))).toBe(1);
    expect(dayAt(STARTS, WAT("2026-12-12T11:59:59"))).toBe(1);
    expect(dayAt(STARTS, WAT("2026-12-12T12:00:00"))).toBe(2);
    expect(dayAt(STARTS, WAT("2026-12-16T11:59:59"))).toBe(5);
    expect(dayAt(STARTS, WAT("2026-12-16T12:00:00"))).toBeNull();
  });

  describe("on chain (one-second blocks)", () => {
    beforeEach(() => { clearBlockCache(); resetActivityCaches(); });

    it("a game in the block stamped 11:59:59 WAT is outside / the earlier day; 12:00:00 is inside / the next day", async () => {
      const genesis = Date.parse("2026-12-10T00:00:00Z") / 1000;
      const { client, blockAt } = fakeChain(genesis, 1, Date.parse("2026-12-17T00:00:00Z") / 1000);
      const boundaries = await boundaryBlocks(client, STARTS, Date.parse("2026-12-17T00:00:00Z"));
      expect(boundaries).toEqual(STARTS.map(blockAt));
      const at = (iso: string) => dayOfBlock(blockAt(WAT(iso)), boundaries);
      expect(at("2026-12-11T11:59:59")).toBeNull(); // before the bounty
      expect(at("2026-12-11T12:00:00")).toBe(1);
      expect(at("2026-12-12T11:59:59")).toBe(1);
      expect(at("2026-12-12T12:00:00")).toBe(2);
      expect(at("2026-12-15T11:59:59")).toBe(4);
      expect(at("2026-12-15T12:00:00")).toBe(5);
      expect(at("2026-12-16T11:59:59")).toBe(5); // the last second of the bounty
      expect(at("2026-12-16T12:00:00")).toBeNull(); // after it

      const seen = new Map<string, ActivityEntry>();
      const from = boundaries[0]!, to = boundaries[5]! - 1n;
      addActivityLogs(seen, [
        game(A, blockAt(WAT("2026-12-11T11:59:59"))), // too early: not even read
        game(A, blockAt(WAT("2026-12-11T12:00:00"))), // day 1
        game(C, blockAt(WAT("2026-12-12T11:59:59"))), // day 1
        game(C, blockAt(WAT("2026-12-12T12:00:00"))), // day 2
        game(C, blockAt(WAT("2026-12-16T12:00:00"))), // too late
      ], GAME2048_ADDRESS, from, to);
      const s = summarize(seen.values(), boundaries);
      expect(s.get(A)?.playDays).toEqual([1]);
      expect(s.get(C)?.playDays).toEqual([1, 2]);
    });

    it("with five-second blocks, the first block at or after 12:00:00 opens the day even if stamped 12:00:04", async () => {
      const genesis = Date.parse("2026-12-10T00:00:01Z") / 1000; // blocks at …:01, …:06, …, so none at 12:00:00 WAT exactly
      const { client } = fakeChain(genesis, 5, Date.parse("2026-12-13T00:00:00Z") / 1000);
      const boundaries = await boundaryBlocks(client, STARTS, Date.parse("2026-12-13T00:00:00Z"));
      const blockStamped = (iso: string) => BigInt((Date.parse(`${iso}+01:00`) / 1000 - genesis) / 5);
      expect(dayOfBlock(blockStamped("2026-12-11T11:59:56"), boundaries)).toBeNull();
      expect(dayOfBlock(blockStamped("2026-12-11T12:00:01"), boundaries)).toBe(1);
      expect(dayOfBlock(blockStamped("2026-12-12T11:59:56"), boundaries)).toBe(1);
      expect(dayOfBlock(blockStamped("2026-12-12T12:00:01"), boundaries)).toBe(2);
      // Days the chain hasn't reached are null; blocks so far stay on the last reached day.
      expect(boundaries.slice(2)).toEqual([null, null, null, null]);
      expect(dayOfBlock(blockStamped("2026-12-12T23:59:56"), boundaries)).toBe(2);
    });
  });
});

describe("daily players: real play days, 4 in a row", () => {
  it("longestRun: a missed day breaks the run", () => {
    expect(longestRun([1, 2, 3, 4])).toBe(4);
    expect(longestRun([2, 3, 4, 5])).toBe(4);
    expect(longestRun([1, 2, 4, 5])).toBe(2); // missed day 3
    expect(longestRun([1, 2, 3, 5])).toBe(3); // missed day 4: never 4 in a row
    expect(longestRun([1, 3, 5])).toBe(1);
    expect(longestRun([5, 4, 3, 2, 1])).toBe(5);
    expect(longestRun([])).toBe(0);
  });

  it("currentRun: still alive until the day ends, gone after a missed day", () => {
    expect(currentRun([1, 2, 3], 3)).toBe(3); // played today
    expect(currentRun([1, 2, 3], 4)).toBe(3); // hasn't played yet today: not broken yet
    expect(currentRun([1, 2, 3, 4], 4)).toBe(4);
    expect(currentRun([1, 2, 3], 5)).toBe(0); // missed day 4: broken
    expect(currentRun([1, 2, 4], 4)).toBe(1); // a fresh run after the miss
    expect(currentRun([], 2)).toBe(0);
  });

  it("only ScoreSubmitted (a finished game) makes a play day: XP alone (e.g. a streak shield day) does not", () => {
    const boundaries = [100n, 200n, 300n, 400n, 500n, 600n];
    const seen = new Map<string, ActivityEntry>();
    addActivityLogs(seen, [game(A, 150n), xp(A, 250n, 40), game(A, 350n), game(A, 450n), game(A, 550n)], GAME2048_ADDRESS, 100n, 599n);
    const p = summarize(seen.values(), boundaries).get(A)!;
    expect(p.playDays).toEqual([1, 3, 4, 5]);
    expect(longestRun(p.playDays)).toBe(3); // day 2 had XP but no finished game: no 4-day run
  });

  it("several games on one day count as one play day", () => {
    const boundaries = [100n, 200n, 300n];
    const seen = new Map<string, ActivityEntry>();
    addActivityLogs(seen, [game(A, 110n), game(A, 120n), game(A, 199n), game(A, 200n)], GAME2048_ADDRESS, 100n, 299n);
    expect(summarize(seen.values(), boundaries).get(A)?.playDays).toEqual([1, 2]);
  });
});

describe("shoppers: paid Shop purchases inside the window", () => {
  it("counts distinct paid transactions, any item; free items and purchases outside the window don't count", () => {
    const boundaries = [100n, 200n, 300n];
    const seen = new Map<string, ActivityEntry>();
    const tx = `0x${"ab".repeat(32)}`;
    addActivityLogs(seen, [
      buy(A, 110n, 10n ** 18n, tx), buy(A, 110n, 10n ** 18n, tx), // two items in one transaction: one purchase
      log(PURCHASE_TOPICS[1], A, 150n, `0x${pad(1)}${pad(5n * 10n ** 18n)}`),
      log(PURCHASE_TOPICS[2], A, 250n, `0x${pad(2)}${pad(1n)}`),
      buy(A, 160n, 0n), // free
      buy(A, 99n, 10n ** 18n), // before the window
      buy(A, 300n, 10n ** 18n), // at the exclusive end
    ], GAME2048_ADDRESS, 100n, 299n);
    expect(summarize(seen.values(), boundaries).get(A)?.purchases).toBe(3);
  });

  it("every purchase event counts (shield, XP boost, Undo, cosmetic), one per transaction, on the day its block falls in", () => {
    const boundaries = [100n, 200n, 300n, 400n];
    const seen = new Map<string, ActivityEntry>();
    addActivityLogs(seen, [
      log(PURCHASE_TOPICS[0], A, 110n, `0x${pad(1)}${pad(5n * 10n ** 17n)}`),                    // shield, day 1
      log(PURCHASE_TOPICS[1], A, 220n, `0x${pad(2)}${pad(1_000)}${pad(15n * 10n ** 17n)}`),       // XP boost 2x, day 2
      log(PURCHASE_TOPICS[2], A, 250n, `0x${pad(3)}${pad(15n * 10n ** 18n)}`),                     // Undo x3, day 2
      log(PURCHASE_TOPICS[3], A, 330n, `0x${pad(42)}${pad(5n * 10n ** 18n)}`),                     // cosmetic 42, day 3
      log(PURCHASE_TOPICS[3], A, 340n, `0x${pad(43)}${pad(0)}`),                                   // free cosmetic: not counted
      log(PURCHASE_TOPICS[2], A, 150n, `0x${pad(1)}${pad(0)}`),                                    // free Undo claim: not counted
    ], GAME2048_ADDRESS, 100n, 399n);
    const p = summarize(seen.values(), boundaries).get(A)!;
    expect(p.purchases).toBe(4);
    expect(p.playDays).toEqual([]);
  });
});

describe("addActivityLogs", () => {
  it("dedupes repeated reads and ignores other contracts, other events and removed logs", () => {
    const seen = new Map<string, ActivityEntry>();
    const l = xp(A, 120n, 30);
    expect(addActivityLogs(seen, [l, l, { ...l }], GAME2048_ADDRESS, 100n, 200n)).toBe(1);
    expect(addActivityLogs(seen, [{ ...xp(A, 121n, 5), address: "0x0000000000000000000000000000000000000001" }], GAME2048_ADDRESS, 100n, 200n)).toBe(0);
    expect(addActivityLogs(seen, [{ ...xp(A, 122n, 5), removed: true }], GAME2048_ADDRESS, 100n, 200n)).toBe(0);
    expect(addActivityLogs(seen, [{ ...xp(A, 123n, 5), topics: [`0x${"11".repeat(32)}`, topicFor(A)] }], GAME2048_ADDRESS, 100n, 200n)).toBe(0);
    expect([...seen.values()]).toEqual([{ block: 120n, player: A, kind: "xp", amount: 30n, tx: l.transactionHash }]);
    expect(ACTIVITY_TOPICS).toHaveLength(6);
  });

  it("the saved scan round-trips", () => {
    const seen = new Map<string, ActivityEntry>();
    addActivityLogs(seen, [game(A, 101n), xp(A, 101n, 25), buy(C, 102n, 7n)], GAME2048_ADDRESS, 100n, 200n);
    const back = decodeActivity(encodeActivity({ fromBlock: 100n, scannedTo: 150n, seen }), 100n)!;
    expect(back.scannedTo).toBe(150n);
    expect([...back.seen.entries()]).toEqual([...seen.entries()]);
    expect(decodeActivity(encodeActivity({ fromBlock: 100n, scannedTo: 150n, seen }), 99n)).toBeNull(); // another window
    expect(decodeActivity("not json", 100n)).toBeNull();
  });
});

describe("daily leaderboard", () => {
  it("ranks by XP earned that day only; ties go to whoever earned first, then the lower address", () => {
    const boundaries = [100n, 200n, 300n];
    const seen = new Map<string, ActivityEntry>();
    const D = "0x00000000000000000000000000000000000000dd";
    addActivityLogs(seen, [
      xp(A, 110n, 50), xp(A, 150n, 30), // day 1: 80
      xp(C, 105n, 80), // day 1: 80, earlier
      xp(D, 120n, 20), xp(D, 210n, 500), // day 1: 20; day 2: 500
      xp(A, 199n, 1), xp(A, 200n, 7), // 199 is day 1 (81), 200 is day 2
    ], GAME2048_ADDRESS, 100n, 299n);
    const players = summarize(seen.values(), boundaries).values();
    const list = [...players];
    expect(dailyBoard(list, 1).map((r) => [r.id, r.xp])).toEqual([[A, 81n], [C, 80n], [D, 20n]]);
    expect(dailyBoard(list, 2).map((r) => [r.rank, r.id, r.xp])).toEqual([[1, D, 500n], [2, A, 7n]]);
    expect(dailyBoard(list, 1, (id) => id !== A).map((r) => [r.rank, r.id])).toEqual([[1, C], [2, D]]);
    // An exact tie goes to the earlier first XP block.
    const tie = new Map<string, ActivityEntry>();
    addActivityLogs(tie, [xp(D, 110n, 10), xp(C, 120n, 10)], GAME2048_ADDRESS, 100n, 299n);
    expect(dailyBoard(summarize(tie.values(), boundaries).values(), 1).map((r) => r.id)).toEqual([D, C]);
  });
});

describe("equalShare", () => {
  it("splits a G$ pool equally, rounded down to 0.01 G$ so the shares never exceed it", () => {
    expect(equalShare(50_000, 1)).toBe(50_000);
    expect(equalShare(50_000, 4)).toBe(12_500);
    expect(equalShare(50_000, 3)).toBe(16_666.66);
    expect(equalShare(45_000, 7)).toBe(6_428.57);
    expect(equalShare(45_000, 0)).toBeNull();
    expect(equalShare(50_000, 3)! * 3).toBeLessThanOrEqual(50_000);
  });
});
