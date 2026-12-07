/**
 * The stricter referral rules (rules version 2) and the request limits, as pure functions
 * (lib/referrals.ts referralProgress, requestLimit, eligibleNow). The routes are covered end to end
 * in referralRoutes.test.ts.
 */
import { describe, expect, it } from "vitest";
import { ANCHOR_BLOCK, ANCHOR_TIME, blockDay, blockToUnix, unixToBlock } from "./stats/config";
import type { SessionLog } from "./stats/state";
import {
  MAX_PAID_REFERRALS, MIN_PAYOUT_REFERRALS, REFERRAL_REVIEW_TEXT, REFERRAL_RULES, REFERRAL_RULE_TEXT, countByInviter,
  eligibleNow, payoutNotification, recheckSummary, referralProgress, requestLimit, type PayoutRequest,
} from "./referrals";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const W = "0x00000000000000000000000000000000000000a1";
const OTHER = "0x00000000000000000000000000000000000000b2";
/** Joined at 00:00:00 UTC on 20 Nov 2026, so the wait ends at 00:00 UTC on 22 Nov. */
const JOINED = Date.UTC(2026, 10, 20);
const WAIT_END = JOINED + 48 * HOUR;
const NOW = JOINED + 20 * DAY;
const blockAt = (ms: number) => unixToBlock(ms / 1000);
const logOf = (times: number[], coveredFrom = 0): SessionLog => ({ coveredFrom, throughBlock: blockAt(NOW), wallets: { [W]: times.map(blockAt) } });
const progress = (times: number[], coveredFrom = 0, now = NOW) => referralProgress(W, JOINED, logOf(times, coveredFrom), now);

describe("block time", () => {
  it("unixToBlock is the inverse of blockToUnix (first block at or after a time), and blockDay is the UTC day", () => {
    for (const b of [ANCHOR_BLOCK - 5, ANCHOR_BLOCK, ANCHOR_BLOCK + 86_400]) expect(unixToBlock(blockToUnix(b))).toBe(b);
    expect(unixToBlock(ANCHOR_TIME + 0.5)).toBe(ANCHOR_BLOCK + 1);
    expect(blockDay(blockAt(Date.UTC(2026, 10, 20, 23, 59, 59)))).toBe("2026-11-20");
    expect(blockDay(blockAt(Date.UTC(2026, 10, 21)))).toBe("2026-11-21");
  });
});

describe("referralProgress: a referral's games under the rules", () => {
  it("3 games on 2 different days after the 48-hour wait count", () => {
    expect(progress([WAIT_END + HOUR, WAIT_END + 2 * HOUR, WAIT_END + DAY])).toEqual({ games: 3, days: 2, qualified: true, countsFrom: WAIT_END });
  });

  it("(a) 2 games aren't enough, even on 2 days", () => {
    expect(progress([WAIT_END + HOUR, WAIT_END + DAY])).toMatchObject({ games: 2, days: 2, qualified: false });
  });

  it("(b) any number of games on one UTC day isn't enough; the day changes at midnight UTC", () => {
    expect(progress([WAIT_END + HOUR, WAIT_END + 2 * HOUR, WAIT_END + 3 * HOUR, WAIT_END + 4 * HOUR])).toMatchObject({ games: 4, days: 1, qualified: false });
    const midnight = WAIT_END + DAY;
    expect(progress([midnight - 2_000, midnight - 1_000, midnight])).toMatchObject({ games: 3, days: 2, qualified: true });
  });

  it("(c) a game exactly 48 hours after joining counts; one second earlier doesn't", () => {
    expect(progress([WAIT_END, WAIT_END + DAY, WAIT_END + DAY + HOUR])).toMatchObject({ games: 3, qualified: true });
    expect(progress([WAIT_END - 1_000, WAIT_END + DAY, WAIT_END + DAY + HOUR])).toMatchObject({ games: 2, qualified: false });
  });

  it("games before joining or during the wait never count", () => {
    expect(progress([JOINED - DAY, JOINED + HOUR, JOINED + DAY, WAIT_END - HOUR])).toMatchObject({ games: 0, days: 0, qualified: false });
  });

  it("before the wait ends nothing counts yet: 'not yet', even with no history loaded", () => {
    expect(referralProgress(W, JOINED, null, JOINED + HOUR)).toEqual({ games: 0, days: 0, qualified: false, countsFrom: WAIT_END });
  });

  it("'can't tell' (null) while the loaded history doesn't reach back to the end of the wait", () => {
    expect(progress([WAIT_END + DAY], blockAt(WAIT_END) + 1).qualified).toBeNull();
    expect(progress([WAIT_END + DAY], blockAt(WAIT_END)).qualified).toBe(false); // covered: really not enough
    expect(referralProgress(W, JOINED, null, NOW).qualified).toBeNull();
    expect(referralProgress(OTHER, JOINED, logOf([]), NOW).qualified).toBe(false); // covered, no games at all
  });

  it("games already loaded settle it even while older history is still loading", () => {
    expect(progress([WAIT_END + 3 * DAY, WAIT_END + 3 * DAY + HOUR, WAIT_END + 4 * DAY], blockAt(WAIT_END + 2 * DAY)).qualified).toBe(true);
  });

  it("(d) verification is separate: a referral counts toward payment only with both", () => {
    const records = { [W]: { referrer: OTHER, at: JOINED }, "0xc": { referrer: OTHER, at: JOINED }, "0xd": { referrer: OTHER, at: JOINED } };
    const qualified = new Set([W, "0xc"]), verified = new Set([W, "0xd"]);
    const c = countByInviter(records, () => true, (i) => verified.has(i), (i) => qualified.has(i)).get(OTHER);
    expect(c).toEqual({ address: OTHER, joined: 3, played: 3, verified: 2, eligible: 1 });
  });
});

describe("requestLimit: one request every 7 days, at most 20 paid referrals in 30 days", () => {
  const T = Date.UTC(2026, 11, 3);
  const request = (over: Partial<PayoutRequest>): PayoutRequest => ({
    id: Math.random().toString(36), inviter: W, payTo: W, invitees: [], count: 10, amountG: 26_350, rewardPerReferralG: 2_635,
    status: "paid", createdAt: T - 60 * DAY, snapshot: { joined: 10, played: 10, verified: 10, eligible: 10 }, ...over,
  });

  it("with no earlier requests: room for 20, not blocked", () => {
    expect(requestLimit(W, [], T)).toEqual({ room: MAX_PAID_REFERRALS, blocked: null });
  });

  it("7 days from the last request's creation, whatever its status or rules", () => {
    for (const status of ["pending", "paid", "rejected"] as const) {
      expect(requestLimit(W, [request({ status, count: 1, createdAt: T - 6 * DAY })], T).blocked).toEqual({ reason: "cooldown", until: T + DAY });
    }
    expect(requestLimit(W, [request({ status: "rejected", createdAt: T - 7 * DAY })], T).blocked).toBeNull();
  });

  it("other players' requests don't count", () => {
    expect(requestLimit(W, [request({ inviter: OTHER, createdAt: T - DAY, decidedAt: T - DAY, count: 20 })], T)).toEqual({ room: 20, blocked: null });
  });

  it("paid referrals use up room for 30 days from when they were paid", () => {
    expect(requestLimit(W, [request({ count: 10, createdAt: T - 29 * DAY, decidedAt: T - 20 * DAY })], T)).toEqual({ room: 10, blocked: null });
    expect(requestLimit(W, [request({ count: 10, createdAt: T - 40 * DAY, decidedAt: T - 31 * DAY })], T)).toEqual({ room: 20, blocked: null });
    expect(requestLimit(W, [request({ count: 10, createdAt: T - 20 * DAY })], T).room).toBe(10); // no decidedAt: its creation
    expect(requestLimit(W, [request({ status: "rejected", count: 15, createdAt: T - 20 * DAY, decidedAt: T - 20 * DAY })], T).room).toBe(20);
  });

  it(`with fewer than ${MIN_PAYOUT_REFERRALS} left, blocked until enough of the window frees up`, () => {
    const reqs = [
      request({ count: 5, createdAt: T - 26 * DAY, decidedAt: T - 25 * DAY }),
      request({ count: 8, createdAt: T - 11 * DAY, decidedAt: T - 10 * DAY }),
    ];
    expect(requestLimit(W, reqs, T)).toEqual({ room: 0, blocked: { reason: "cap", until: T + 5 * DAY } }); // 13 used; the 5 free on day +5
    const full = [
      request({ count: 10, createdAt: T - 21 * DAY, decidedAt: T - 20 * DAY }),
      request({ count: 10, createdAt: T - 9 * DAY, decidedAt: T - 8 * DAY }),
    ];
    expect(requestLimit(W, full, T).blocked).toEqual({ reason: "cap", until: T + 10 * DAY });
  });

  it("when both limits apply, the later date is the one given", () => {
    const capped = request({ count: 15, createdAt: T - 26 * DAY, decidedAt: T - 25 * DAY }); // cap until T + 5d
    expect(requestLimit(W, [capped, request({ status: "rejected", createdAt: T - DAY })], T).blocked).toEqual({ reason: "cooldown", until: T + 6 * DAY });
    expect(requestLimit(W, [capped, request({ status: "rejected", createdAt: T - 6 * DAY })], T).blocked).toEqual({ reason: "cap", until: T + 5 * DAY });
  });
});

describe("re-checking a request under the rules it was made under", () => {
  it("a current-rules referral is checked on its games (qualified) and verification; an earlier one on played", () => {
    expect(eligibleNow({ played: true, verified: true, qualified: true })).toBe(true);
    expect(eligibleNow({ played: true, verified: true, qualified: false })).toBe(false);
    expect(eligibleNow({ played: true, verified: true, qualified: null })).toBeNull();
    expect(eligibleNow({ played: true, verified: false, qualified: true })).toBe(false);
    expect(eligibleNow({ played: true, verified: true })).toBe(true); // earlier rules: qualified not set
    expect(recheckSummary([{ played: true, verified: true, qualified: true }, { played: true, verified: true, qualified: null }, { played: true, verified: true, qualified: false }]))
      .toEqual({ eligible: 1, notEligible: 1, unknown: 1 });
  });

  it("the owner's Telegram message names the rules the request was made under", () => {
    const base: PayoutRequest = {
      id: "r", inviter: W, payTo: W, invitees: [], count: 10, amountG: 26_350, rewardPerReferralG: 2_635, status: "pending",
      createdAt: 0, snapshot: { joined: 12, played: 11, verified: 10, eligible: 10 },
    };
    expect(payoutNotification(base, null, "https://blockslide.app")).toContain("10 played and verified");
    expect(payoutNotification({ ...base, rules: 2 }, null, "https://blockslide.app")).toContain("10 count (verified, 3+ games on 2+ days after 48 h)");
  });
});

describe("the rules in plain words", () => {
  it("say what counts, the wait, the limits and that rewards are reviewed", () => {
    const text = REFERRAL_RULES.join(" ");
    expect(text).toContain("verified with GoodDollar and have played at least 3 games on at least 2 different days");
    expect(text).toContain("from 48 hours after joining");
    expect(text).toContain("once every 7 days");
    expect(text).toContain("up to 20 friends in any 30 days");
    expect(text).toContain("2,635 G$");
    expect(REFERRAL_RULES).toContain("Rewards are reviewed and can be refused for coordinated or fake referrals.");
    expect(REFERRAL_REVIEW_TEXT).toBe("Rewards are reviewed and can be refused for coordinated or fake referrals.");
    expect(REFERRAL_RULE_TEXT).toContain("at least 3 games on at least 2 different days, starting 48 hours after they joined");
  });
});
