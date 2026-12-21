/**
 * Challenges end to end through the API routes: create, read, accept, result and the profile list.
 * Redis and the chain are faked; transactions on the fake chain are real ABI encodings, decoded by
 * the real decodeSubmittedGame. Nothing touches the network.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, recoverMessageAddress, type Address, type Hash, type Hex } from "viem";
import { CHALLENGE_TTL_MS, MAX_CREATES_PER_WINDOW, challengeCreateMessage } from "./challenges";
import { GAME2048_ADDRESS } from "./constants";
import { CHALLENGE_GAME_ABI } from "./challengeChain";

// The routes are tested as if the feature flag is on; the off state is covered in challengeFlag.test.ts.
vi.mock("./challengeFlag", async (importOriginal) => ({ ...(await importOriginal<typeof import("./challengeFlag")>()), CHALLENGES_ENABLED: true }));

// Well-known Hardhat dev keys: throwaway, never real funds.
const ALICE = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const BOB = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const CAROL = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const lc = (a: string) => a.toLowerCase() as Address;
const SEED = ("0x" + "5c".repeat(31) + "4b") as Hex;
const OTHER_SEED = ("0x" + "77".repeat(32)) as Hex;

// ── fake Redis ─────────────────────────────────────────────────────────────────
const strings = new Map<string, string>();
const zsets = new Map<string, Map<string, number>>();
let redisUp = true;
const fakeRedis = {
  get: async (k: string) => strings.get(k) ?? null,
  set: async (k: string, v: string, o?: { NX?: boolean }) => (o?.NX && strings.has(k) ? null : (strings.set(k, v), "OK")),
  del: async (k: string) => Number(strings.delete(k)),
  mGet: async (ks: string[]) => ks.map((k) => strings.get(k) ?? null),
  incr: async (k: string) => { const n = Number(strings.get(k) ?? 0) + 1; strings.set(k, String(n)); return n; },
  pExpire: async () => true,
  zAdd: async (k: string, items: Array<{ score: number; value: string }>) => {
    const z = zsets.get(k) ?? zsets.set(k, new Map()).get(k)!;
    for (const i of items) z.set(i.value, i.score);
    return items.length;
  },
  zRemRangeByRank: async (k: string, start: number, stop: number) => {
    const z = zsets.get(k); if (!z) return 0;
    const sorted = [...z.entries()].sort((a, b) => a[1] - b[1]);
    const end = stop < 0 ? sorted.length + stop : stop;
    const drop = sorted.slice(start, end + 1);
    drop.forEach(([v]) => z.delete(v));
    return drop.length;
  },
  zRange: async (k: string, start: number, stop: number, o?: { REV?: boolean }) => {
    const sorted = [...(zsets.get(k) ?? new Map()).entries()].sort((a, b) => (o?.REV ? b[1] - a[1] : a[1] - b[1]));
    return sorted.slice(start, stop + 1).map(([v]) => v);
  },
  zRem: async (k: string, members: string[]) => members.filter((m) => zsets.get(k)?.delete(m)).length,
};
vi.mock("../../app/api/_lib/redis", () => ({ getRedis: async () => (redisUp ? fakeRedis : null) }));

// Signatures are checked locally (the real helper falls back to an on-chain check for contract wallets).
vi.mock("./referralStore", () => ({
  verifyWalletSignature: async (address: string, message: string, signature: Hex) =>
    (await recoverMessageAddress({ message, signature })).toLowerCase() === address.toLowerCase(),
}));

// ── fake chain ─────────────────────────────────────────────────────────────────
interface FakeTx { tx: { hash: Hash; from: Address; to: Address | null; input: Hex }; receipt: { status: "success" | "reverted"; blockNumber: bigint; logs: Array<{ address: Address; topics: Hex[]; data: Hex }> } | null; time: bigint }
const chain = new Map<string, FakeTx>();
const sessions = new Map<string, { active: boolean; startTime: bigint; seedHash: Hex }>();
let chainUp = true;
vi.mock("./challengeChain", async (importOriginal) => {
  const real = await importOriginal<typeof import("./challengeChain")>();
  return {
    ...real,
    readSubmittedGame: async (hash: Hash) => {
      if (!chainUp) throw new Error("rpc down");
      const t = chain.get(hash.toLowerCase());
      if (!t) return "not_found";
      if (!t.receipt) return "pending";
      return real.decodeSubmittedGame(t.tx, t.receipt, t.time);
    },
    readSession: async (player: Address) => {
      if (!chainUp) throw new Error("rpc down");
      return sessions.get(player.toLowerCase()) ?? { active: false, startTime: 0n, seedHash: ("0x" + "00".repeat(32)) as Hex };
    },
    readUsernames: async (players: Address[]) => Object.fromEntries(players.filter((p) => lc(p) === lc(ALICE.address)).map((p) => [lc(p), "alice"])),
    // The server's scan (challengeScan.ts): the head, ScoreSubmitted logs and block times of the fake chain.
    // Like Celo, a reverted transaction has no logs.
    readHead: async () => {
      if (!chainUp) throw new Error("rpc down");
      return 84_900_000n + BigInt(txCount) + 10n;
    },
    readScoreLogs: async (from: bigint, to: bigint) => {
      if (!chainUp) throw new Error("rpc down");
      return [...chain.values()]
        .filter((t) => t.receipt?.status === "success" && t.receipt.blockNumber >= from && t.receipt.blockNumber <= to)
        .map((t) => ({ player: lc(t.tx.from), tx: t.tx.hash, block: Number(t.receipt!.blockNumber), logIndex: 0 }));
    },
    readBlockTime: async (block: bigint) => {
      const t = [...chain.values()].find((x) => x.receipt?.blockNumber === block);
      return Number(t ? t.time : nowSec()) * 1000;
    },
  };
});

let txCount = 0;
const nowSec = () => BigInt(Math.floor(Date.now() / 1000));
/** Puts a submitScore transaction on the fake chain and returns its hash. */
function submitted(from: Address, score: bigint, opts: { seed?: Hex; to?: Address; status?: "success" | "reverted"; time?: bigint; pending?: boolean; tile?: number } = {}): Hash {
  const hash = ("0x" + (++txCount).toString(16).padStart(64, "0")) as Hash;
  const tile = opts.tile ?? 1024;
  chain.set(hash, {
    tx: { hash, from, to: opts.to ?? GAME2048_ADDRESS, input: encodeFunctionData({ abi: CHALLENGE_GAME_ABI, functionName: "submitScore", args: [score, tile, 650n, opts.seed ?? SEED, 9n] }) },
    receipt: opts.pending ? null : {
      status: opts.status ?? "success", blockNumber: 84_900_000n + BigInt(txCount),
      logs: [{ address: GAME2048_ADDRESS, topics: encodeEventTopics({ abi: CHALLENGE_GAME_ABI, eventName: "ScoreSubmitted", args: { player: from } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }, { type: "uint32" }], [score, tile]) }],
    },
    time: opts.time ?? nowSec(),
  });
  return hash;
}

const startSession = (player: Address, seed: Hex, startedSecAgo = 30) =>
  sessions.set(lc(player), { active: true, startTime: nowSec() - BigInt(startedSecAgo), seedHash: keccak256(seed) });

// ── routes ─────────────────────────────────────────────────────────────────────
import { GET as LIST, POST as CREATE } from "../../app/api/challenges/route";
import { GET as READ } from "../../app/api/challenges/[id]/route";
import { POST as ACCEPT } from "../../app/api/challenges/[id]/accept/route";
import { POST as RESULT } from "../../app/api/challenges/[id]/result/route";
import { GET as CRON } from "../../app/api/challenges/scan/route";
import { REPORT_LIMITS } from "./challenges";

const req = (url: string, body?: unknown, ip?: string) =>
  new NextRequest(url, body === undefined ? undefined : {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...(ip ? { "x-forwarded-for": `${ip}, 10.0.0.1` } : {}) },
  });

async function create(signer = ALICE, gameTx?: Hash, opts: { issuedAt?: string; address?: string } = {}) {
  const tx = gameTx ?? submitted(signer.address, 12_340n);
  const issuedAt = opts.issuedAt ?? new Date().toISOString();
  const address = opts.address ?? signer.address;
  const signature = await signer.signMessage({ message: challengeCreateMessage(address, tx, issuedAt) });
  const res = await CREATE(req("http://localhost/api/challenges", { address, gameTx: tx, issuedAt, signature }));
  return { res, json: await res.json(), body: { address, gameTx: tx, issuedAt, signature } };
}
const accept = async (id: string, address: string) => {
  const res = await ACCEPT(req(`http://localhost/api/challenges/${id}/accept`, { address }), { params: { id } });
  return { res, json: await res.json() };
};
const report = async (id: string, txHash: string) => {
  const res = await RESULT(req(`http://localhost/api/challenges/${id}/result`, { txHash }), { params: { id } });
  return { res, json: await res.json() };
};
const read = async (id: string) => {
  const res = await READ(req(`http://localhost/api/challenges/${id}`), { params: { id } });
  return { res, json: await res.json() };
};

beforeEach(() => {
  strings.clear(); zsets.clear(); chain.clear(); sessions.clear();
  redisUp = true; chainUp = true;
  vi.useRealTimers();
});

describe("creating a challenge", () => {
  it("makes a 48-hour challenge from the signer's own game, with a link carrying seed and score", async () => {
    const before = Date.now();
    const { res, json } = await create();
    expect(res.status).toBe(201);
    const c = json.challenge;
    expect(c).toMatchObject({ challenger: lc(ALICE.address), seed: SEED, score: 12_340, highestTile: 1024, moveCount: 650, opponent: null, result: null, status: "open" });
    expect(c.expiresAt - c.createdAt).toBe(CHALLENGE_TTL_MS);
    expect(c.createdAt).toBeGreaterThanOrEqual(before);
    expect(json.path).toBe(`/challenge/${c.id}?seed=${SEED}&score=12340`);
    const again = await read(c.id);
    expect(again.json.challenge.id).toBe(c.id);
    expect(again.json.names).toEqual({ [lc(ALICE.address)]: "alice" });
  });

  it("a replayed signature returns the same challenge instead of a new one", async () => {
    const first = await create();
    const res = await CREATE(req("http://localhost/api/challenges", first.body));
    expect(res.status).toBe(200);
    expect((await res.json()).challenge.id).toBe(first.json.challenge.id);
  });

  it("one game can back several challenges", async () => {
    const tx = submitted(ALICE.address, 5_000n);
    const a = await create(ALICE, tx);
    const b = await create(ALICE, tx, { issuedAt: new Date(Date.now() - 1000).toISOString() });
    expect(a.res.status).toBe(201);
    expect(b.res.status).toBe(201);
    expect(a.json.challenge.id).not.toBe(b.json.challenge.id);
  });

  it("refuses someone else's game, a wrong signer, a stale signature and a bad request", async () => {
    const bobsGame = submitted(BOB.address, 50_000n);
    expect((await create(ALICE, bobsGame)).json.code).toBe("not_your_game");
    // Signed by Bob but claiming to be Alice.
    const forged = await create(BOB, submitted(ALICE.address, 1n), { address: ALICE.address });
    expect(forged.res.status).toBe(401);
    const stale = await create(ALICE, undefined, { issuedAt: new Date(Date.now() - 11 * 60_000).toISOString() });
    expect(stale.res.status).toBe(401);
    const bad = await CREATE(req("http://localhost/api/challenges", { address: "0x12", gameTx: "0x34" }));
    expect(bad.status).toBe(400);
  });

  it("refuses transactions that aren't a successful game on the game contract", async () => {
    expect((await create(ALICE, submitted(ALICE.address, 10n, { status: "reverted" }))).json.code).toBe("not_a_game");
    expect((await create(ALICE, submitted(ALICE.address, 10n, { to: BOB.address }))).json.code).toBe("not_a_game");
    const pending = await create(ALICE, submitted(ALICE.address, 10n, { pending: true }));
    expect(pending.res.status).toBe(409);
    expect(pending.json.code).toBe("game_pending");
    expect((await create(ALICE, ("0x" + "ee".repeat(32)) as Hash)).json.code).toBe("game_pending");
  });

  it("a failed attempt doesn't use up the signature: the same signature works once the game confirms", async () => {
    const tx = submitted(ALICE.address, 10n, { pending: true });
    const first = await create(ALICE, tx);
    expect(first.json.code).toBe("game_pending");
    chain.get(tx)!.receipt = { status: "success", blockNumber: 1n, logs: [{ address: GAME2048_ADDRESS, topics: encodeEventTopics({ abi: CHALLENGE_GAME_ABI, eventName: "ScoreSubmitted", args: { player: ALICE.address } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }, { type: "uint32" }], [10n, 1024]) }] };
    const res = await CREATE(req("http://localhost/api/challenges", first.body));
    expect(res.status).toBe(201);
  });

  it(`limits a wallet to ${MAX_CREATES_PER_WINDOW} a day`, async () => {
    const tx = submitted(ALICE.address, 100n);
    for (let i = 0; i < MAX_CREATES_PER_WINDOW; i++) {
      const { res } = await create(ALICE, tx, { issuedAt: new Date(Date.now() - i * 1000).toISOString() });
      expect(res.status).toBe(201);
    }
    const over = await create(ALICE, tx, { issuedAt: new Date(Date.now() - 60_000).toISOString() });
    expect(over.res.status).toBe(429);
  });

  it("says unavailable when Redis or Celo is down", async () => {
    redisUp = false;
    expect((await create()).res.status).toBe(503);
    redisUp = true;
    chainUp = false;
    expect((await create()).res.status).toBe(503);
  });
});

describe("accepting a challenge", () => {
  it("the first friend whose on-chain session uses the challenge seed takes it", async () => {
    const { json } = await create();
    const id = json.challenge.id;
    // Before Bob's session is on chain.
    expect((await accept(id, BOB.address)).json.code).toBe("no_session");
    startSession(BOB.address, SEED);
    const ok = await accept(id, BOB.address);
    expect(ok.res.status).toBe(200);
    expect(ok.json.challenge).toMatchObject({ opponent: lc(BOB.address), status: "accepted" });
    // Accepting again is harmless; Carol is too late.
    expect((await accept(id, BOB.address)).res.status).toBe(200);
    startSession(CAROL.address, SEED);
    const late = await accept(id, CAROL.address);
    expect(late.res.status).toBe(409);
    expect(late.json.code).toBe("taken");
  });

  it("refuses the challenger, a session on another seed, an expired session and an expired challenge", async () => {
    const { json } = await create();
    const id = json.challenge.id;
    startSession(ALICE.address, SEED);
    expect((await accept(id, ALICE.address)).json.code).toBe("own_challenge");
    startSession(BOB.address, OTHER_SEED);
    expect((await accept(id, BOB.address)).json.code).toBe("no_session");
    startSession(BOB.address, SEED, 2 * 3600 + 5);
    expect((await accept(id, BOB.address)).json.code).toBe("no_session");

    vi.useFakeTimers({ now: Date.now() + CHALLENGE_TTL_MS + 1000, toFake: ["Date"] });
    startSession(BOB.address, SEED);
    const expired = await accept(id, BOB.address);
    expect(expired.res.status).toBe(410);
  });

  it("404s an unknown or malformed id", async () => {
    expect((await accept("AAAAAAAAAAAA", BOB.address)).res.status).toBe(404);
    expect((await accept("nope", BOB.address)).res.status).toBe(404);
  });
});

describe("recording the result", () => {
  async function accepted() {
    const { json } = await create();
    startSession(BOB.address, SEED);
    await accept(json.challenge.id, BOB.address);
    return json.challenge.id as string;
  }

  it("a higher score wins; the result shows on both profiles", async () => {
    const id = await accepted();
    const { res, json } = await report(id, submitted(BOB.address, 13_200n, { tile: 2048 }));
    expect(res.status).toBe(200);
    expect(json.challenge.status).toBe("opponent_won");
    expect(json.challenge.result).toMatchObject({ score: 13_200, highestTile: 2048 });
    for (const who of [ALICE.address, BOB.address]) {
      const list = await (await LIST(req(`http://localhost/api/challenges?address=${who}`))).json();
      expect(list.challenges.map((c: { id: string }) => c.id)).toEqual([id]);
      expect(list.challenges[0].status).toBe("opponent_won");
    }
  });

  it("a lower score loses and an equal score ties", async () => {
    const lose = await accepted();
    expect((await report(lose, submitted(BOB.address, 12_000n))).json.challenge.status).toBe("challenger_won");
    const tie = await accepted();
    expect((await report(tie, submitted(BOB.address, 12_340n))).json.challenge.status).toBe("tied");
  });

  it("the first recorded game is the result; reporting it again is harmless", async () => {
    const id = await accepted();
    const first = submitted(BOB.address, 100n);
    expect((await report(id, first)).res.status).toBe(200);
    expect((await report(id, first)).res.status).toBe(200);
    const second = await report(id, submitted(BOB.address, 99_999n));
    expect(second.res.status).toBe(409);
    expect(second.json.code).toBe("finished");
    expect((await read(id)).json.challenge.result.score).toBe(100);
  });

  it("refuses another board, another player, the challenger, a late game and an early one", async () => {
    const id = await accepted();
    expect((await report(id, submitted(BOB.address, 50_000n, { seed: OTHER_SEED }))).json.code).toBe("wrong_seed");
    expect((await report(id, submitted(CAROL.address, 50_000n))).json.code).toBe("taken");
    expect((await report(id, submitted(ALICE.address, 50_000n))).json.code).toBe("own_challenge");
    const late = await report(id, submitted(BOB.address, 50_000n, { time: nowSec() + BigInt(CHALLENGE_TTL_MS / 1000) + 60n }));
    expect(late.res.status).toBe(410);
    const early = await report(id, submitted(BOB.address, 50_000n, { time: nowSec() - 3600n }));
    expect(early.json.code).toBe("too_early");
    expect((await report(id, submitted(BOB.address, 1n, { status: "reverted" }))).json.code).toBe("not_a_game");
    expect((await read(id)).json.challenge.result).toBeNull();
  });

  it("a game finished before expiry still counts when reported after it", async () => {
    const id = await accepted();
    const tx = submitted(BOB.address, 20_000n);
    vi.useFakeTimers({ now: Date.now() + CHALLENGE_TTL_MS + 3_600_000, toFake: ["Date"] });
    const { res, json } = await report(id, tx);
    expect(res.status).toBe(200);
    expect(json.challenge.status).toBe("opponent_won");
  });

  it("a result with no accept makes its player the opponent", async () => {
    const { json } = await create();
    const id = json.challenge.id;
    const { res, json: out } = await report(id, submitted(CAROL.address, 1_000n));
    expect(res.status).toBe(200);
    expect(out.challenge).toMatchObject({ opponent: lc(CAROL.address), status: "challenger_won" });
    const list = await (await LIST(req(`http://localhost/api/challenges?address=${CAROL.address}`))).json();
    expect(list.challenges).toHaveLength(1);
  });

  it("an unconfirmed game asks the client to retry", async () => {
    const id = await accepted();
    const { res, json } = await report(id, submitted(BOB.address, 1n, { pending: true }));
    expect(res.status).toBe(409);
    expect(json.code).toBe("game_pending");
  });
});

describe("profiles", () => {
  it("list a wallet's challenges newest first, and nothing for a stranger", async () => {
    const a = await create(ALICE, submitted(ALICE.address, 1n));
    await new Promise((r) => setTimeout(r, 5));
    const b = await create(ALICE, submitted(ALICE.address, 2n));
    const list = await (await LIST(req(`http://localhost/api/challenges?address=${ALICE.address}`))).json();
    expect(list.challenges.map((c: { id: string }) => c.id)).toEqual([b.json.challenge.id, a.json.challenge.id]);
    const none = await (await LIST(req(`http://localhost/api/challenges?address=${CAROL.address}`))).json();
    expect(none.challenges).toEqual([]);
    expect((await LIST(req("http://localhost/api/challenges?address=0x12"))).status).toBe(400);
    redisUp = false;
    expect((await LIST(req(`http://localhost/api/challenges?address=${ALICE.address}`))).status).toBe(503);
  });
});

describe("the server finds results without the friend's device", () => {
  it("reading the challenge looks on Celo first: an accepted friend's unreported game is the result", async () => {
    const { json } = await create();
    const id = json.challenge.id;
    startSession(BOB.address, SEED);
    await accept(id, BOB.address);
    submitted(BOB.address, 15_000n, { tile: 2048 }); // never reported
    const { json: out } = await read(id);
    expect(out.challenge).toMatchObject({ status: "opponent_won", result: { score: 15_000, highestTile: 2048 } });
  });

  it("with no accept either, the profile list finds the friend's game and the friend becomes the opponent", async () => {
    const { json } = await create();
    submitted(CAROL.address, 900n); // Carol's device never reached the server
    const list = await (await LIST(req(`http://localhost/api/challenges?address=${ALICE.address}`))).json();
    expect(list.challenges[0]).toMatchObject({ id: json.challenge.id, opponent: lc(CAROL.address), status: "challenger_won" });
    const carols = await (await LIST(req(`http://localhost/api/challenges?address=${CAROL.address}`))).json();
    expect(carols.challenges.map((c: { id: string }) => c.id)).toEqual([json.challenge.id]);
  });

  it("a failed scan never fails the read", async () => {
    const { json } = await create();
    chainUp = false;
    const { res, json: out } = await read(json.challenge.id);
    expect(res.status).toBe(200);
    expect(out.challenge.status).toBe("open");
  });

  it("the cron runs the scan only with the right CRON_SECRET", async () => {
    const cron = (auth?: string) => CRON(new Request("http://localhost/api/challenges/scan", auth ? { headers: { authorization: auth } } : undefined));
    vi.stubEnv("CRON_SECRET", "");
    expect((await cron("Bearer x")).status).toBe(503);
    vi.stubEnv("CRON_SECRET", "s3cret-for-tests");
    expect((await cron()).status).toBe(401);
    expect((await cron("Bearer wrong-secret-xx")).status).toBe(401);
    const { json } = await create();
    startSession(BOB.address, SEED);
    await accept(json.challenge.id, BOB.address);
    submitted(BOB.address, 1n);
    const res = await cron("Bearer s3cret-for-tests");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ran: true, recorded: [json.challenge.id] });
    expect((await read(json.challenge.id)).json.challenge.status).toBe("challenger_won");
    vi.unstubAllEnvs();
  });
});

describe("rate limits on accept and result", () => {
  // Inside one fixed minute, so the window can't roll over mid-test.
  const freeze = () => vi.useFakeTimers({ now: Math.floor(Date.now() / 60_000) * 60_000 + 1_000, toFake: ["Date"] });

  it(`${REPORT_LIMITS.perIp} a minute per IP, then 429 slow_down with Retry-After; other IPs are unaffected`, async () => {
    const { json } = await create();
    const id = json.challenge.id;
    freeze();
    const hit = (ip: string) => ACCEPT(req(`http://localhost/api/challenges/${id}/accept`, { address: BOB.address }, ip), { params: { id } });
    for (let i = 0; i < REPORT_LIMITS.perIp; i++) expect((await hit("203.0.113.7")).status).toBe(409); // no_session, but counted
    const over = await hit("203.0.113.7");
    expect(over.status).toBe(429);
    expect((await over.json()).code).toBe("slow_down");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(Number(over.headers.get("retry-after"))).toBeLessThanOrEqual(60);
    // Results share the per-IP count.
    const r = await RESULT(req(`http://localhost/api/challenges/${id}/result`, { txHash: "0x" + "ab".repeat(32) }, "203.0.113.7"), { params: { id } });
    expect(r.status).toBe(429);
    expect((await hit("198.51.100.9")).status).toBe(409);
    // The next minute starts a new window.
    vi.setSystemTime(Date.now() + 60_000);
    expect((await hit("203.0.113.7")).status).toBe(409);
  });

  it(`${REPORT_LIMITS.perChallenge} a minute per challenge, whatever the IP; other challenges are unaffected`, async () => {
    const a = (await create()).json.challenge.id;
    const b = (await create()).json.challenge.id;
    freeze();
    const hit = (id: string, n: number) => RESULT(req(`http://localhost/api/challenges/${id}/result`, { txHash: "0x" + "cd".repeat(32) }, `192.0.2.${n}`), { params: { id } });
    for (let i = 0; i < REPORT_LIMITS.perChallenge; i++) expect((await hit(a, i)).status).toBe(409); // game_pending (unknown tx), but counted
    const over = await hit(a, 200);
    expect(over.status).toBe(429);
    expect((await over.json()).code).toBe("slow_down");
    expect((await hit(b, 201)).status).toBe(409);
  });
});
