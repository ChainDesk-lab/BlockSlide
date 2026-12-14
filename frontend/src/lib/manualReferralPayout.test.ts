/**
 * scripts/manual-referral-payout.ts (src/lib/manualReferralPayout.ts): the dry run, who is excluded,
 * the backup, and the request --apply creates. Redis is an in-memory fake behind the same `sendCommand`
 * interface the script uses, recording every command it receives; nothing touches the network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MANUAL_PAYOUT, guardedRedis, runManualPayout, type Exec, type RunOptions } from "./manualReferralPayout";
import { CLAIMED_KEY, PAYOUTS_KEY, REFERRALS_KEY, RULES_V2_LIVE_AT, parsePayout } from "./referrals";
import { EVENT_BIT } from "./stats/config";

const ME = MANUAL_PAYOUT.inviter;
const OTHER_INVITER = "0x00000000000000000000000000000000000000ff";
const w = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const CUTOFF = RULES_V2_LIVE_AT;
const DAY = 86_400_000;

let hashes: Map<string, Map<string, string>>;
let strings: Map<string, string>;
let commands: string[][];
let backupDir: string;
/** Runs just before a command reaches the fake Redis (to simulate another writer). */
let beforeCommand: ((cmd: string[]) => void) | null;
const h = (k: string) => (hashes.get(k) ?? hashes.set(k, new Map()).get(k)) as Map<string, string>;

const exec: Exec = async (args) => {
  beforeCommand?.(args);
  commands.push(args);
  const [cmd, key, field, value] = args;
  switch (cmd) {
    case "HGETALL": return [...h(key)].flat();
    case "GET": return strings.get(key) ?? null;
    case "HSETNX": return h(key).has(field) ? 0 : (h(key).set(field, value), 1);
    case "HDEL": return Number(h(key).delete(field));
    default: throw new Error(`fake Redis: unexpected ${cmd}`);
  }
};

function refer(invitee: string, at: number, referrer: string = ME) {
  h(REFERRALS_KEY).set(invitee, JSON.stringify({ referrer, at }));
}
function request(id: string, inviter: string, status: "pending" | "paid" | "rejected", invitees: string[], extra: Record<string, unknown> = {}) {
  h(PAYOUTS_KEY).set(id, JSON.stringify({
    id, inviter, payTo: inviter, invitees, count: invitees.length, amountG: invitees.length * 2_635, rewardPerReferralG: 2_635,
    status, createdAt: CUTOFF - 5 * DAY, snapshot: { joined: 0, played: 0, verified: 0, eligible: 0 }, ...extra,
  }));
  if (status !== "rejected") for (const i of invitees) h(CLAIMED_KEY).set(i, id);
}
const played = (...wallets: string[]) => strings.set("stats:v1:state", JSON.stringify({
  addrs: Object.fromEntries(wallets.map((a) => [a, [1, 1, 1, 0, 1 << EVENT_BIT.SessionStarted, "0"]])),
}));

/** Every referral below is his unless noted; verified only matters for the saved counts. */
const A = w(0xa1), B = w(0xa2), C = w(0xa3), PAID = w(0xb1), PENDING_ELSEWHERE = w(0xb2), AT_CUTOFF = w(0xc1), AFTER = w(0xc2), NOT_HIS = w(0xd1);
function seed() {
  refer(A, CUTOFF - 20 * DAY);
  refer(B, CUTOFF - 10 * DAY);
  refer(C, CUTOFF - 1); // one millisecond before the cutoff
  refer(PAID, CUTOFF - 15 * DAY);
  refer(PENDING_ELSEWHERE, CUTOFF - 12 * DAY);
  refer(AT_CUTOFF, CUTOFF); // exactly at the cutoff: not before it
  refer(AFTER, CUTOFF + 2 * DAY);
  refer(NOT_HIS, CUTOFF - 9 * DAY, OTHER_INVITER);
  request("old-paid", ME, "paid", [PAID], { rules: 2 }); // his earlier paid request (not a one-off): doesn't block, its referral is excluded
  // Claimed entries are keyed by referral alone: any request holding one excludes it, whoever's it is.
  request("other-pending", OTHER_INVITER, "pending", [PENDING_ELSEWHERE]);
  played(A, B, PAID);
}
const verifiedAll = async (addrs: string[]) => Object.fromEntries(addrs.map((a) => [a, a === A]));

async function run(apply: boolean, verify: RunOptions["verify"] = verifiedAll) {
  const lines: string[] = [];
  const redis = guardedRedis(exec, (l) => lines.push(l));
  const result = await runManualPayout(redis, { apply, backupDir, verify, log: (l) => lines.push(l), now: Date.parse("2026-12-12T15:00:00Z"), newId: () => "manual-test-1" });
  return { ...result, lines, out: lines.join("\n") };
}
const writes = () => commands.filter(([c]) => c === "HSETNX" || c === "HDEL");

beforeEach(() => {
  hashes = new Map(); strings = new Map(); commands = []; beforeCommand = null;
  backupDir = mkdtempSync(join(tmpdir(), "manual-payout-test-"));
});
afterEach(() => rmSync(backupDir, { recursive: true, force: true }));

describe("dry run (the default)", () => {
  it("prints every referral with when it joined and whether another request holds it, then the count and total", async () => {
    seed();
    const { plan, request: saved, out, lines } = await run(false);
    expect(saved).toBeNull();
    // His seven referrals, oldest first; the other inviter's isn't listed.
    expect(plan.rows.map((r) => r.invitee)).toEqual([A, PAID, PENDING_ELSEWHERE, B, C, AT_CUTOFF, AFTER]);
    expect(out).not.toContain(NOT_HIS);
    expect(lines.find((l) => l.includes(A))).toMatch(new RegExp(`${A}  joined 2026-11-17T17:29:00Z  claimed: no  INCLUDED`));
    expect(lines.find((l) => l.includes(PAID))).toContain("claimed: paid request old-paid  excluded: already in another request");
    expect(lines.find((l) => l.includes(PENDING_ELSEWHERE))).toContain("claimed: pending request other-pending  excluded: already in another request");
    expect(lines.find((l) => l.includes(AFTER))).toContain("excluded: joined after the cutoff");
    expect(out).toContain("Excluded: 2 joined after the cutoff, 2 already in another request");
    expect(out).toContain(`Included: 3 × 2,635 G$ = 7,905 G$, paid to ${ME}`);
    expect(out).toContain("Referrals recorded: 7 (played 3, verified now 1)");
    expect(out).toContain("Dry run: nothing was written.");
  });

  it("sends only reads to Redis and writes no file", async () => {
    seed();
    await run(false);
    expect(new Set(commands.map(([c]) => c))).toEqual(new Set(["HGETALL", "GET"]));
    expect(writes()).toEqual([]);
    expect(readdirSync(backupDir)).toEqual([]);
  });
});

describe("who is excluded", () => {
  it("joined at or after the cutoff, or already in a pending or paid request; verification never excludes anyone", async () => {
    seed();
    const { plan } = await run(false);
    expect(plan.included).toEqual([A, B, C]); // B and C aren't verified: still included
    const status = Object.fromEntries(plan.rows.map((r) => [r.invitee, r.status]));
    expect(status).toMatchObject({
      [C]: "included", [AT_CUTOFF]: "joined_after_cutoff", [AFTER]: "joined_after_cutoff",
      [PAID]: "already_claimed", [PENDING_ELSEWHERE]: "already_claimed",
    });
  });

  it("a referral released by a rejected request can be paid", async () => {
    seed();
    request("rejected-earlier", ME, "rejected", [A]);
    expect((await run(false)).plan.included).toContain(A);
  });
});

describe("--apply", () => {
  it("backs up both payout keys first, then reserves the referrals and saves one pending manual request, printing every write", async () => {
    seed();
    const before = { requests: Object.fromEntries(h(PAYOUTS_KEY)), claimed: Object.fromEntries(h(CLAIMED_KEY)) };
    let backupExistedAtFirstWrite: boolean | null = null;
    beforeCommand = ([cmd]) => {
      if ((cmd === "HSETNX" || cmd === "HDEL") && backupExistedAtFirstWrite === null) backupExistedAtFirstWrite = readdirSync(backupDir).length === 1;
    };
    const { request: req, backupPath, lines } = await run(true);
    expect(backupExistedAtFirstWrite).toBe(true);

    // The backup: a new timestamped file with both keys exactly as they were.
    expect(backupPath).toBe(join(backupDir, `manual-referral-payout-${ME}-2026-12-12T15-00-00-000Z.json`));
    const backup = JSON.parse(readFileSync(backupPath as string, "utf8"));
    expect(backup.keys).toEqual({ [PAYOUTS_KEY]: { type: "hash", value: before.requests }, [CLAIMED_KEY]: { type: "hash", value: before.claimed } });
    expect(backup.willWrite).toEqual({ [PAYOUTS_KEY]: ["manual-test-1"], [CLAIMED_KEY]: [A, B, C] });

    // One pending request, as specified.
    const saved = parsePayout(h(PAYOUTS_KEY).get("manual-test-1") as string);
    expect(saved).toEqual(req);
    expect(saved).toMatchObject({
      inviter: ME, payTo: ME, status: "pending", invitees: [A, B, C], count: 3, amountG: 7_905, rewardPerReferralG: 2_635,
      rules: "manual-oneoff-2026-12", note: "Approved by Soso: pre-v2 referrals, all joiners",
      snapshot: { joined: 7, played: 3, verified: 1, eligible: 3 },
    });
    expect([...h(PAYOUTS_KEY).keys()].filter((id) => id.startsWith("manual"))).toEqual(["manual-test-1"]);

    // Reserved, so no other request can take them; nothing else changed.
    expect([A, B, C].map((i) => h(CLAIMED_KEY).get(i))).toEqual(["manual-test-1", "manual-test-1", "manual-test-1"]);
    expect(h(CLAIMED_KEY).get(PAID)).toBe("old-paid");
    expect(writes().map(([c, k, f]) => `${c} ${k} ${f}`)).toEqual([
      `HSETNX ${CLAIMED_KEY} ${A}`, `HSETNX ${CLAIMED_KEY} ${B}`, `HSETNX ${CLAIMED_KEY} ${C}`, `HSETNX ${PAYOUTS_KEY} manual-test-1`,
    ]);
    // Every write was printed, with its result.
    const printed = lines.filter((l) => l.startsWith("WRITE "));
    expect(printed).toHaveLength(4);
    expect(printed[0]).toBe(`WRITE HSETNX ${CLAIMED_KEY} ${A} manual-test-1`);
    expect(printed[3]).toBe(`WRITE HSETNX ${PAYOUTS_KEY} manual-test-1 ${JSON.stringify(req)}`);
    expect(lines.filter((l) => l === "  -> 1")).toHaveLength(4);
  });

  it("never overwrites a backup file", async () => {
    seed();
    writeFileSync(join(backupDir, `manual-referral-payout-${ME}-2026-12-12T15-00-00-000Z.json`), "earlier");
    await expect(run(true)).rejects.toThrow(/EEXIST/);
    expect(writes()).toEqual([]);
  });

  it("writes nothing to Redis if the backup can't be written", async () => {
    seed();
    const blocker = join(backupDir, "a-file");
    writeFileSync(blocker, "");
    backupDir = join(blocker, "sub"); // a directory under a file: can't be created
    await expect(run(true)).rejects.toThrow();
    expect(writes()).toEqual([]);
    backupDir = join(blocker, ".."); // so afterEach removes the temp dir
  });

  it("refuses while he has a pending request, after a paid one-off, or with nothing to pay", async () => {
    seed();
    request("his-pending", ME, "pending", [B]);
    await expect(run(true)).rejects.toThrow(/pending request his-pending/);

    hashes = new Map(); seed();
    request("manual-earlier", ME, "paid", [A], { rules: "manual-oneoff-2026-12" });
    await expect(run(true)).rejects.toThrow(/already paid: manual-earlier/);

    hashes = new Map();
    refer(AFTER, CUTOFF + DAY);
    await expect(run(true)).rejects.toThrow(/no referral to pay/);
    expect(writes()).toEqual([]);
    expect(readdirSync(backupDir)).toEqual([]);
  });

  it("refuses when verification can't be read for the saved counts (the dry run still reports)", async () => {
    seed();
    const unknown = async () => null;
    expect((await run(false, unknown)).out).toContain("verified now unknown");
    await expect(run(true, unknown)).rejects.toThrow(/verification couldn't be read/);
    expect(writes()).toEqual([]);
  });

  it("if another request takes a referral meanwhile, releases what it reserved and saves nothing", async () => {
    seed();
    beforeCommand = ([cmd, , field]) => { if (cmd === "HSETNX" && field === C) h(CLAIMED_KEY).set(C, "someone-else"); };
    await expect(run(true)).rejects.toThrow(new RegExp(`${C} was claimed by another request just now`));
    expect(h(CLAIMED_KEY).get(A)).toBeUndefined();
    expect(h(CLAIMED_KEY).get(B)).toBeUndefined();
    expect(h(CLAIMED_KEY).get(C)).toBe("someone-else");
    expect(h(PAYOUTS_KEY).has("manual-test-1")).toBe(false);
    expect(writes().filter(([c]) => c === "HDEL").map(([, , f]) => f)).toEqual([A, B]);
  });
});

describe("the Redis guard", () => {
  it("refuses writes to any key but the two payout keys, before anything is sent", async () => {
    const lines: string[] = [];
    const redis = guardedRedis(exec, (l) => lines.push(l));
    await expect(redis.hSetNX(REFERRALS_KEY, A, "{}")).rejects.toThrow(`refusing a write to ${REFERRALS_KEY}`);
    await expect(redis.hDel("stats:v1:state", "x")).rejects.toThrow(/refusing a write/);
    expect(commands).toEqual([]);
    expect(lines).toEqual([]);
    expect(existsSync(backupDir)).toBe(true);
  });
});
