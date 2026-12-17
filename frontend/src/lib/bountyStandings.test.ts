/**
 * Bounties: Bounty 1 keeps its original data, a live bounty shows its current standings, and a
 * completed one shows only its five winners, ranked by XP earned in the window, with no wallet
 * addresses in what the page or the public API receives.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAddress } from "viem";
import { bounties, getBountyStatus } from "../config/bounties";
import { compareStandings, confirmedStandings, publicStandings, rankStandings, toPublicBounty, type PlayerSnapshot, type StandingRow } from "./bountyStandings";
import { BountyStandings, PastBountyCard } from "../components/BountyPanels";

const ADDR = /0x[0-9a-fA-F]{40}/;
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const snap = (rows: Array<[number, number, string | null, number?]>) =>
  new Map<string, PlayerSnapshot>(rows.map(([n, xp, username, firstSeen]) => [addr(n), { id: addr(n), xp: BigInt(xp), username, firstSeen: firstSeen ?? 1000 + n }]));

describe("Bounty 1 keeps its original data", () => {
  it("is the first configured bounty, with its original title, description, dates, prize and criteria", () => {
    const b1 = bounties[0];
    expect(b1).toMatchObject({
      id: "bounty-1",
      title: "BlockSlide Launch Bounty",
      description: "Join the BlockSlide launch celebration! Compete with verified players worldwide to earn top rankings and prizes.",
      startTime: "2026-08-01T11:00:00Z",
      endTime: "2026-08-03T22:59:59Z",
      prizes: "$30 prize pool",
      winnerCriteria: "Top 5 verified players by XP earned during the bounty period",
    });
    expect(b1.howToParticipate).toHaveLength(6);
    expect(bounties.map((b) => b.id)).toEqual(["bounty-1", "bounty-2", "bounty-3", "bounty-4", "bounty-5", "bounty-6"]);
  });

  it("is numbered and listed on the page with the other completed bounties", () => {
    const pub = bounties.map((b, i) => toPublicBounty(b, i, "ended", { phase: "final", winners: [], participants: 0 }));
    expect(pub.map((b) => b.number)).toEqual([1, 2, 3, 4, 5, 6]);
    const html = renderToStaticMarkup(createElement(PastBountyCard, { bounty: pub[0] }));
    expect(html).toContain("Bounty #1");
    expect(html).toContain("BlockSlide Launch Bounty");
    expect(html).toContain("$30 prize pool");
    expect(html).toContain("1 Aug 2026, 11:00 – 3 Aug 2026, 22:59 UTC");
    // The page no longer special-cases or drops any bounty.
    const page = readFileSync(join(__dirname, "../../app/bounty/page.tsx"), "utf8");
    expect(page).not.toMatch(/bounty-1|\.slice\(/);
    expect(page).toContain('all.filter((b) => b.status === "ended" && b.id !== currentBounty.id)');
  });
});

describe("Ranking", () => {
  it("ranks by XP earned inside the window, not total XP", () => {
    const start = snap([[1, 1_000_000, "Whale"], [2, 0, "Newcomer"]]);
    const end = snap([[1, 1_000_500, "Whale"], [2, 9_000, "Newcomer"]]);
    expect(rankStandings(start, end).map((r) => [r.username, r.bountyXp])).toEqual([["Newcomer", 9000n], ["Whale", 500n]]);
  });

  it("leaves out players who earned nothing, and counts a player first seen mid-bounty from zero", () => {
    const rows = rankStandings(snap([[1, 50, "A"]]), snap([[1, 50, "A"], [2, 40, "B"]]));
    expect(rows.map((r) => r.username)).toEqual(["B"]);
  });

  it("breaks ties deterministically: earliest player first, then the lower address (the leaderboard rule)", () => {
    const end = snap([[3, 100, "C", 50], [1, 100, "A", 60], [2, 100, "B", 50]]);
    expect(rankStandings(new Map(), end).map((r) => r.username)).toEqual(["B", "C", "A"]);
    const a: StandingRow = { id: addr(1), username: null, firstSeen: 1, bountyXp: 5n };
    expect(compareStandings(a, { ...a })).toBe(0);
    // Same input in any order gives the same output.
    const shuffled = new Map([...end.entries()].reverse());
    expect(rankStandings(new Map(), shuffled)).toEqual(rankStandings(new Map(), end));
  });

  it("compares XP as BigInt (cumulative XP can exceed 2^53)", () => {
    const big = 2n ** 60n;
    const rows = rankStandings(new Map(), new Map([
      [addr(1), { id: addr(1), xp: big + 1n, username: "A", firstSeen: 1 }],
      [addr(2), { id: addr(2), xp: big + 2n, username: "B", firstSeen: 1 }],
    ]));
    expect(rows.map((r) => r.username)).toEqual(["B", "A"]);
  });
});

const many = (n: number): StandingRow[] =>
  Array.from({ length: n }, (_, i) => ({ id: addr(i + 1), username: i % 4 === 3 ? null : `P${i + 1}`, firstSeen: i, bountyXp: BigInt((n - i) * 100) }));

describe("Public view", () => {
  it("a live bounty shows its current participants with their live XP (top 50)", () => {
    const v = publicStandings("live", many(60));
    expect(v.phase).toBe("live");
    if (v.phase !== "live") return;
    expect(v.entries).toHaveLength(50);
    expect(v.participants).toBe(60);
    expect(v.entries[0]).toEqual({ rank: 1, id: addr(1), username: "P1", xp: "6000" });
  });

  it("a completed bounty shows only the five winners, in XP order, and no addresses", () => {
    const v = publicStandings("ended", many(75));
    expect(v.phase).toBe("final");
    if (v.phase !== "final") return;
    expect(v.winners.map((w) => w.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(v.winners.map((w) => Number(w.xp))).toEqual([7500, 7400, 7300, 7200, 7100]);
    expect(v.participants).toBe(75);
    expect(JSON.stringify(v)).not.toMatch(ADDR);
    expect(v).not.toHaveProperty("entries");
    for (const w of v.winners) expect(Object.keys(w).sort()).toEqual(["displayName", "profile", "rank", "xp"]);
  });

  it("fewer than five participants: every one is a winner, and nothing is padded", () => {
    const v = publicStandings("ended", many(3));
    if (v.phase !== "final") throw new Error("expected final");
    expect(v.winners).toHaveLength(3);
    const html = renderToStaticMarkup(createElement(BountyStandings, { standings: v }));
    expect((html.match(/<li/g) ?? []).length).toBe(3);
    expect(html).toContain("Only 3 verified players earned XP during this bounty.");
    const none = renderToStaticMarkup(createElement(BountyStandings, { standings: publicStandings("ended", []) }));
    expect(none).toContain("there are no winners");
  });

  it("a winner without a username is shown as an unnamed player, with no address and no profile link", () => {
    const v = publicStandings("ended", many(5)); // P4 has no username
    if (v.phase !== "final") throw new Error("expected final");
    expect(v.winners[3]).toEqual({ rank: 4, displayName: null, profile: null, xp: "200" });
    const html = renderToStaticMarkup(createElement(BountyStandings, { standings: v }));
    expect(html).toContain("Unnamed player");
    expect(html).not.toMatch(ADDR);
    expect(html).not.toMatch(/0x0{4,}/); // no shortened address either
    expect(html).toContain('href="/profile/P1"');
    expect((html.match(/href=/g) ?? []).length).toBe(4);
    expect(html).toContain("Winners · Final Standings");
  });

  it("a live bounty's list still links each player by address, as before", () => {
    const html = renderToStaticMarkup(createElement(BountyStandings, { standings: publicStandings("live", many(6)) }));
    expect(html).toContain("Live Standings");
    expect(html).toContain(`href="/profile/${addr(1)}"`);
    expect((html.match(/<li/g) ?? []).length).toBe(6);
  });

  it("upcoming shows nothing; a failed read says so instead of showing an empty list", () => {
    expect(publicStandings("upcoming", many(3))).toEqual({ phase: "upcoming" });
    expect(publicStandings("ended", null)).toEqual({ phase: "unavailable" });
    expect(renderToStaticMarkup(createElement(BountyStandings, { standings: { phase: "unavailable" } }))).toContain("can&#x27;t be loaded");
  });
});

describe("Lifecycle: live to completed", () => {
  it("status follows the end time", () => {
    const b = bounties[2];
    expect(getBountyStatus(b, new Date("2026-08-16T00:00:00Z"))).toBe("upcoming");
    expect(getBountyStatus(b, new Date("2026-08-20T00:00:00Z"))).toBe("live");
    expect(getBountyStatus(b, new Date(b.endTime))).toBe("live"); // the end instant is still live
    expect(getBountyStatus(b, new Date(Date.parse(b.endTime) + 1000))).toBe("ended");
  });

  it("the same standings switch from the live list to five winners once the bounty ends", () => {
    const rows = many(30);
    const live = publicStandings("live", rows), done = publicStandings("ended", rows);
    expect(live.phase === "live" && live.entries.length).toBe(30);
    expect(done.phase === "final" && done.winners.length).toBe(5);
    if (live.phase === "live" && done.phase === "final") expect(done.winners.map((w) => w.xp)).toEqual(live.entries.slice(0, 5).map((e) => e.xp));
  });
});

// ── The public route ─────────────────────────────────────────────────────

const START = 100n, END = 200n;
function fakeSubgraph(byBlock: Record<string, Array<[number, number, string | null]>>) {
  return vi.fn(async (_url: string, init: { body: string }) => {
    const q = JSON.parse(init.body).query as string;
    const block = /block: \{ number: (\d+) \}/.exec(q)?.[1] ?? "latest";
    const after = /id_gt: "([^"]*)"/.exec(q)?.[1] ?? "0x";
    const players = (byBlock[block] ?? []).map(([n, xp, username]) => ({ id: addr(n), xp: String(xp), username, firstSeen: String(1000 + n) }))
      .filter((p) => p.id > after);
    return new Response(JSON.stringify({ data: { players } }), { status: 200 });
  });
}

async function loadRoute(now: string, config: Array<{ id: string; startTime: string; endTime: string }>) {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  process.env.SUBGRAPH_URL = "https://subgraph.test";
  vi.doMock("../config/bounties", async (orig) => {
    const real = (await orig()) as typeof import("../config/bounties");
    return { ...real, bounties: config.map((c, i) => ({ ...real.bounties[0], ...c, title: `Test ${i + 1}` })) };
  });
  vi.doMock("./blockResolver", () => ({
    resolveBlockByTime: async (_c: unknown, d: Date) => (config.some((c) => Date.parse(c.endTime) === d.getTime()) ? END : START),
  }));
  return import("../../app/api/bounties/route");
}

const tenPlayers: Array<[number, number, string | null]> = Array.from({ length: 10 }, (_, i) => [i + 1, (i + 1) * 1000, i === 1 ? null : `U${i + 1}`]);

describe("GET /api/bounties", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.doUnmock("../config/bounties"); vi.doUnmock("./blockResolver"); delete process.env.SUBGRAPH_URL; });

  it("a completed bounty's response holds only five winners and no wallet addresses", async () => {
    vi.stubGlobal("fetch", fakeSubgraph({ [String(START)]: [], [String(END)]: tenPlayers, latest: tenPlayers }));
    const { GET } = await loadRoute("2026-09-01T00:00:00Z", [{ id: "t1", startTime: "2026-08-01T00:00:00Z", endTime: "2026-08-02T00:00:00Z" }]);
    const raw = await (await GET()).text();
    expect(raw).not.toMatch(ADDR);
    const body = JSON.parse(raw);
    expect(body.bounties[0].standings.phase).toBe("final");
    expect(body.bounties[0].standings.winners.map((w: { displayName: string | null }) => w.displayName)).toEqual(["U10", "U9", "U8", "U7", "U6"]);
    expect(body.bounties[0].standings.participants).toBe(10);
  });

  it("a completed bounty is judged at its end block, not now", async () => {
    // After the end, U1 earns a fortune; it must not change the final result.
    const later: Array<[number, number, string | null]> = [...tenPlayers.slice(1), [1, 99_000_000, "U1"]];
    vi.stubGlobal("fetch", fakeSubgraph({ [String(START)]: [], [String(END)]: tenPlayers, latest: later }));
    const { GET } = await loadRoute("2026-09-01T00:00:00Z", [{ id: "t1", startTime: "2026-08-01T00:00:00Z", endTime: "2026-08-02T00:00:00Z" }]);
    const body = await (await GET()).json();
    expect(body.bounties[0].standings.winners[0]).toMatchObject({ displayName: "U10", xp: "10000" });
  });

  it("a live bounty returns its current participants; after the end time the same route returns five winners", async () => {
    const cfg = [{ id: "t1", startTime: "2026-08-01T00:00:00Z", endTime: "2026-08-10T00:00:00Z" }];
    vi.stubGlobal("fetch", fakeSubgraph({ [String(START)]: [], [String(END)]: tenPlayers, latest: tenPlayers }));
    let { GET } = await loadRoute("2026-08-05T00:00:00Z", cfg);
    let body = await (await GET()).json();
    expect(body.bounties[0].status).toBe("live");
    expect(body.bounties[0].standings.entries).toHaveLength(10);
    expect(body.bounties[0].standings.entries[0]).toMatchObject({ rank: 1, username: "U10", xp: "10000" });

    ({ GET } = await loadRoute("2026-08-10T00:00:01Z", cfg));
    body = await (await GET()).json();
    expect(body.bounties[0].status).toBe("ended");
    expect(body.bounties[0].standings.winners).toHaveLength(5);
    expect(body.bounties[0].standings).not.toHaveProperty("entries");
  });

  it("all completed bounties get the same treatment, and a subgraph failure is reported, not hidden", async () => {
    const cfg = [1, 2, 3].map((n) => ({ id: `t${n}`, startTime: `2026-0${n}-01T00:00:00Z`, endTime: `2026-0${n}-02T00:00:00Z` }));
    vi.stubGlobal("fetch", fakeSubgraph({ [String(START)]: [], [String(END)]: tenPlayers }));
    let { GET } = await loadRoute("2026-09-01T00:00:00Z", cfg);
    const body = await (await GET()).json();
    expect(body.bounties.map((b: { number: number }) => b.number)).toEqual([1, 2, 3]);
    for (const b of body.bounties) expect(b.standings.winners).toHaveLength(5);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 502 })));
    ({ GET } = await loadRoute("2026-09-01T00:00:00Z", cfg));
    const failed = await (await GET()).json();
    for (const b of failed.bounties) expect(b.standings).toEqual({ phase: "unavailable" });
  });
});

describe("team-confirmed winners", () => {
  const row = (id: string, username: string | null, xp: bigint): StandingRow => ({ id, username, bountyXp: xp } as StandingRow);
  // Subgraph ids are lowercase wallet addresses.
  const A = "0x00c8279d4b7289b386b60b516151ad54c0cb26c7";
  const B = "0x1111111111111111111111111111111111111111";
  const C = "0xd8bc8bd910e2d0b260e34bd9cd0870a80e53d247";
  const D = "0xf0cee28c693e945129fdb2c32c90ac567aa4f781";
  const rows = [
    row(A, "1234", 492_365n),
    row(B, "Champee_01", 313_090n),
    row(C, "Boloooo", 298_835n),
    row(D, "xthehacker", 295_948n),
  ];
  const prizeTable = [{ place: 1, usd: 10 }, { place: 2, usd: 7 }, { place: 3, usd: 5 }, { place: 4, usd: 5 }, { place: 5, usd: 3 }];
  // As configured: checksummed addresses.
  const confirmed = [
    { place: 2, address: "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247", username: "Boloooo" },
    { place: 1, address: "0x00C8279d4B7289b386b60B516151aD54c0cb26C7", username: "1234" },
    { place: 3, address: "0xF0CEe28C693E945129FdB2c32C90Ac567aA4F781", username: "xthehacker" },
  ];

  it("shows exactly the confirmed wallets by place, final and not provisional", () => {
    const s = confirmedStandings(rows, confirmed, prizeTable);
    expect(s.phase).toBe("final");
    if (s.phase !== "final") return;
    expect(s.provisional).toBe(false);
    expect(s.confirmed).toBe(true);
    expect(s.complete).toBe(true);
    expect(s.participants).toBe(4);
    expect(s.winners.map((w) => [w.rank, w.displayName, w.profile, w.xp, w.leaderboardRank, w.prizeUsd])).toEqual([
      [1, "1234", "1234", "492365", 1, 10],
      [2, "Boloooo", "Boloooo", "298835", 3, 7],
      [3, "xthehacker", "xthehacker", "295948", 4, 5],
    ]);
  });

  it("matches by wallet, not by name: another player taking a winner's name doesn't take their place", () => {
    const impostor = "0x2222222222222222222222222222222222222222";
    const withImpostor = [row(impostor, "1234", 900_000n), ...rows.map((r) => (r.id === A ? row(A, "renamed", r.bountyXp) : r))];
    const s = confirmedStandings(withImpostor, confirmed, prizeTable);
    if (s.phase !== "final") throw new Error("expected final");
    // Place 1 is still wallet A, with its XP and its current name; the impostor is not a winner.
    expect(s.winners[0]).toMatchObject({ rank: 1, displayName: "renamed", xp: "492365", leaderboardRank: 2 });
    expect(s.winners.map((w) => w.xp)).not.toContain("900000");
  });

  it("matches the address in any letter case, and keeps the configured name when the player has none", () => {
    const s = confirmedStandings([row(D.toUpperCase().replace("0X", "0x"), null, 5n)], [{ place: 1, address: D, username: "xthehacker" }], prizeTable);
    if (s.phase !== "final") throw new Error("expected final");
    expect(s.winners).toEqual([{ rank: 1, displayName: "xthehacker", profile: "xthehacker", xp: "5", leaderboardRank: 1, prizeUsd: 10 }]);
  });

  it("never drops a confirmed winner whose wallet is missing from the standings", () => {
    const s = confirmedStandings(rows, [{ place: 1, address: "0x3333333333333333333333333333333333333333", username: "ghost" }], prizeTable);
    if (s.phase !== "final") throw new Error("expected final");
    expect(s.winners).toEqual([{ rank: 1, displayName: "ghost", profile: "ghost", xp: "0", prizeUsd: 10 }]);
  });
});

describe("Season 5 Leaderboard Race config", () => {
  it("identifies the three confirmed winners by wallet address, in order (the prize recipients of Safe tx 0x04fb…78c0)", () => {
    const race = bounties.find((b) => b.id === "bounty-4");
    expect(race?.confirmedWinners).toEqual([
      { place: 1, address: "0x00C8279d4B7289b386b60B516151aD54c0cb26C7", username: "1234" },
      { place: 2, address: "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247", username: "Boloooo" },
      { place: 3, address: "0xF0CEe28C693E945129FdB2c32C90Ac567aA4F781", username: "xthehacker" },
    ]);
  });

  it("every configured winner address is a valid checksummed address, with no duplicates", () => {
    for (const b of bounties) {
      const list = b.confirmedWinners ?? [];
      for (const w of list) expect(getAddress(w.address)).toBe(w.address);
      expect(new Set(list.map((w) => w.address.toLowerCase())).size).toBe(list.length);
      expect(new Set(list.map((w) => w.place)).size).toBe(list.length);
    }
  });
});

describe("confirmed winners on the page", () => {
  it("renders them as final winners, not provisional", () => {
    const rows = [
      { id: "0x00c8279d4b7289b386b60b516151ad54c0cb26c7", username: "1234", bountyXp: 492_365n },
      { id: "0xd8bc8bd910e2d0b260e34bd9cd0870a80e53d247", username: "Boloooo", bountyXp: 298_835n },
      { id: "0xf0cee28c693e945129fdb2c32c90ac567aa4f781", username: "xthehacker", bountyXp: 295_948n },
    ] as StandingRow[];
    const race = bounties.find((b) => b.id === "bounty-4")!;
    const s = confirmedStandings(rows, race.confirmedWinners!, [{ place: 1, usd: 10 }, { place: 2, usd: 7 }, { place: 3, usd: 5 }]);
    const html = renderToStaticMarkup(createElement(BountyStandings, { standings: s }));
    expect(html).toContain("Winners · Final Standings");
    expect(html).not.toContain("Provisional");
    expect(html).not.toContain("Results Being Checked");
    for (const n of ["1234", "Boloooo", "xthehacker"]) expect(html).toContain(n);
    expect(html).toContain("confirmed by the BlockSlide team");
    // The address identifies the winner but is never shown.
    expect(html).not.toMatch(/0x[0-9a-fA-F]{40}/);
  });
});
