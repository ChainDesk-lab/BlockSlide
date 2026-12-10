/**
 * Challenge rules (lib/challenges.ts) and the game-transaction decoder (lib/challengeChain.ts),
 * against real ABI encodings. No network.
 */
import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, type Address, type Hex } from "viem";
import {
  CHALLENGE_TTL_MS, SESSION_TIMEOUT_MS, challengeCreateMessage, challengePath, challengeStartDecision, challengeStatus,
  linkWasChanged, marginText, newChallengeId, outcomeFor, parseLinkClaims, parseRecord, perspectiveOf, timeLeftText,
  ID_RE, type ChallengeRecord,
} from "./challenges";
import { CHALLENGE_GAME_ABI, decodeSubmittedGame } from "./challengeChain";
import { PENDING_MAX_AGE_MS, addPending, isRetryable, parsePending, prunePending } from "./challenges";
import { initGame, applyMove, type Direction } from "./gameLogic";
import { GAME2048_ADDRESS } from "./constants";

const ALICE = "0x00000000000000000000000000000000000000a1" as Address;
const BOB = "0x00000000000000000000000000000000000000b2" as Address;
const SEED = ("0x" + "5c".repeat(31) + "4b") as Hex;
const T0 = Date.UTC(2026, 11, 9, 12, 0, 0);

const record = (over: Partial<ChallengeRecord> = {}): ChallengeRecord => ({
  v: 1, id: "k3J9xQ2mPq7w", challenger: ALICE, seed: SEED, score: 12_340, highestTile: 1024, moveCount: 700,
  gameTx: ("0x" + "11".repeat(32)) as Hex, gameBlock: 84_900_000, gameAt: T0 - 60_000,
  createdAt: T0, expiresAt: T0 + CHALLENGE_TTL_MS, opponent: null, acceptedAt: null, result: null, ...over,
});
const result = (score: number) => ({ score, highestTile: 512, moveCount: 600, tx: ("0x" + "22".repeat(32)) as Hex, block: 84_910_000, at: T0 + 3_600_000 });

describe("challenge status", () => {
  it("is open, then accepted, then expired at 48 hours", () => {
    expect(challengeStatus(record(), T0)).toBe("open");
    expect(challengeStatus(record({ opponent: BOB, acceptedAt: T0 + 1 }), T0 + 2)).toBe("accepted");
    expect(challengeStatus(record(), T0 + CHALLENGE_TTL_MS)).toBe("open");
    expect(challengeStatus(record(), T0 + CHALLENGE_TTL_MS + 1)).toBe("expired");
    expect(challengeStatus(record({ opponent: BOB }), T0 + CHALLENGE_TTL_MS + 1)).toBe("expired");
  });

  it("is decided by score once there is a result, even after expiry", () => {
    const later = T0 + 10 * CHALLENGE_TTL_MS;
    expect(challengeStatus(record({ opponent: BOB, result: result(13_000) }), later)).toBe("opponent_won");
    expect(challengeStatus(record({ opponent: BOB, result: result(12_000) }), later)).toBe("challenger_won");
    expect(challengeStatus(record({ opponent: BOB, result: result(12_340) }), later)).toBe("tied");
  });

  it("reads from each side for profiles", () => {
    const won = record({ opponent: BOB, result: result(13_200) });
    expect(outcomeFor(won, "opponent")).toBe("won");
    expect(outcomeFor(won, "challenger")).toBe("lost");
    expect(marginText(won, "opponent")).toBe("Won by 860");
    expect(marginText(won, "challenger")).toBe("Lost by 860");
    expect(marginText(record({ opponent: BOB, result: result(12_340) }), "challenger")).toBe("Tie");
    expect(marginText(record(), "challenger")).toBeNull();
    expect(outcomeFor(record(), "challenger", T0)).toBe("waiting");
    expect(outcomeFor(record({ opponent: BOB }), "opponent", T0)).toBe("playing");
    expect(outcomeFor(record(), "challenger", T0 + CHALLENGE_TTL_MS + 1)).toBe("expired");
    expect(perspectiveOf(won, ALICE.toUpperCase().replace("0X", "0x"))).toBe("challenger");
    expect(perspectiveOf(won, BOB)).toBe("opponent");
    expect(perspectiveOf(won, null)).toBe("viewer");
  });

  it("shows time left in hours, then minutes", () => {
    expect(timeLeftText(T0 + CHALLENGE_TTL_MS, T0)).toBe("48 h left");
    expect(timeLeftText(T0 + 59 * 60_000, T0)).toBe("59 min left");
    expect(timeLeftText(T0, T0)).toBe("Expired");
  });
});

describe("challenge links", () => {
  it("carry the seed and score; the stored challenge wins any disagreement", () => {
    const c = record();
    expect(challengePath(c)).toBe(`/challenge/k3J9xQ2mPq7w?seed=${SEED}&score=12340`);
    const claims = parseLinkClaims({ seed: SEED.toUpperCase().replace("0X", "0x"), score: "12340" });
    expect(claims).toEqual({ seed: SEED, score: 12_340 });
    expect(linkWasChanged(c, claims)).toBe(false);
    expect(linkWasChanged(c, { seed: SEED, score: 99_999 })).toBe(true);
    expect(linkWasChanged(c, { seed: ("0x" + "00".repeat(32)) as Hex, score: null })).toBe(true);
    expect(parseLinkClaims({ seed: "0x1234", score: "-5" })).toEqual({ seed: null, score: null });
    expect(parseLinkClaims({ seed: [SEED, "x"], score: ["7"] })).toEqual({ seed: SEED, score: 7 });
  });

  it("ids are 12 URL-safe characters and differ", () => {
    const ids = new Set(Array.from({ length: 200 }, () => newChallengeId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(ID_RE.test(id)).toBe(true);
  });

  it("the signed message names the wallet and the game", () => {
    expect(challengeCreateMessage("0xABCDEF0000000000000000000000000000000001", "0xAA" + "0".repeat(62), "2026-12-09T12:00:00.000Z"))
      .toBe(`BlockSlide: challenge a friend to beat my game\nWallet: 0xabcdef0000000000000000000000000000000001\nGame: 0xaa${"0".repeat(62)}\nIssued: 2026-12-09T12:00:00.000Z`);
  });

  it("stored records are validated when read back", () => {
    expect(parseRecord(JSON.stringify(record()))).toEqual(record());
    expect(parseRecord(null)).toBeNull();
    expect(parseRecord("{not json")).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), v: 2 }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), seed: "0x12" }))).toBeNull();
  });
});

describe("starting a challenge game", () => {
  const now = T0;
  const startTime = BigInt(Math.floor((now - 60_000) / 1000));
  it("starts when there is no live session", () => {
    expect(challengeStartDecision(null, SEED, now)).toBe("start");
    expect(challengeStartDecision({ active: false, startTime, seedHash: keccak256(SEED) }, SEED, now)).toBe("start");
  });
  it("resumes a live session already on the challenge seed", () => {
    expect(challengeStartDecision({ active: true, startTime, seedHash: keccak256(SEED) }, SEED, now)).toBe("resume");
  });
  it("won't replace a live game on another seed", () => {
    expect(challengeStartDecision({ active: true, startTime, seedHash: keccak256("0x01") }, SEED, now)).toBe("busy");
  });
  it("treats a session past the 2-hour timeout as gone", () => {
    const old = BigInt(Math.floor((now - SESSION_TIMEOUT_MS - 1000) / 1000));
    expect(challengeStartDecision({ active: true, startTime: old, seedHash: keccak256("0x01") }, SEED, now)).toBe("start");
  });
});

describe("the same seed gives the same game", () => {
  it("same first board and, for the same moves, the same score", () => {
    const play = (moves: Direction[]) => {
      const { state, rng } = initGame(SEED);
      let s = state;
      for (const m of moves) s = applyMove(s, m, rng);
      return s;
    };
    const moves: Direction[] = Array.from({ length: 200 }, (_, i) => (["left", "up", "right", "down"] as const)[(i * 7 + (i >> 2)) % 4]);
    expect(initGame(SEED).state.board).toEqual(initGame(SEED).state.board);
    const a = play(moves), b = play(moves);
    expect(a.board).toEqual(b.board);
    expect(a.score).toBe(b.score);
    expect(initGame(("0x" + "77".repeat(32)) as Hex).state.board).not.toEqual(initGame(SEED).state.board);
  });
});

// ── decoding a submitted game ───────────────────────────────────────────────

const GAME = GAME2048_ADDRESS;
const scoreLog = (player: Address, score: bigint, tile: number, address: Address = GAME) => ({
  address,
  topics: encodeEventTopics({ abi: CHALLENGE_GAME_ABI, eventName: "ScoreSubmitted", args: { player } }) as Hex[],
  data: encodeAbiParameters([{ type: "uint256" }, { type: "uint32" }], [score, tile]),
});
const submitInput = (score: bigint, tile: number, seed: Hex = SEED) =>
  encodeFunctionData({ abi: CHALLENGE_GAME_ABI, functionName: "submitScore", args: [score, tile, 700n, seed, 12n] });
const tx = (input: Hex, from: Address = ALICE, to: Address | null = GAME) => ({ hash: ("0x" + "AB".repeat(32)) as Hex, from, to, input });
const receipt = (logs: ReturnType<typeof scoreLog>[], status: "success" | "reverted" = "success") => ({ status, blockNumber: 84_900_000n, logs });

describe("decodeSubmittedGame", () => {
  it("reads the player, seed, score and block time of a real submitScore", () => {
    const g = decodeSubmittedGame(tx(submitInput(12_340n, 1024)), receipt([scoreLog(ALICE, 12_340n, 1024)]), 1_765_281_600n);
    expect(g).toEqual({
      player: ALICE, seed: SEED, score: 12_340, highestTile: 1024, moveCount: 700, undosUsed: 0,
      tx: "0x" + "ab".repeat(32), block: 84_900_000, at: 1_765_281_600_000,
    });
  });

  it("reads submitScoreWithUndos too", () => {
    const input = encodeFunctionData({ abi: CHALLENGE_GAME_ABI, functionName: "submitScoreWithUndos", args: [5_000n, 512, 300n, SEED, 4n, 2n] });
    const g = decodeSubmittedGame(tx(input), receipt([scoreLog(ALICE, 5_000n, 512)]), 1n);
    expect(g).toMatchObject({ score: 5_000, highestTile: 512, undosUsed: 2 });
  });

  it("refuses anything that isn't a successful game on the game contract", () => {
    const good = submitInput(100n, 16);
    expect(decodeSubmittedGame(tx(good), receipt([scoreLog(ALICE, 100n, 16)], "reverted"), 1n)).toBe("reverted");
    expect(decodeSubmittedGame(tx(good, ALICE, BOB), receipt([scoreLog(ALICE, 100n, 16)]), 1n)).toBe("wrong_contract");
    expect(decodeSubmittedGame(tx(good, ALICE, null), receipt([]), 1n)).toBe("wrong_contract");
    const start = encodeFunctionData({ abi: [{ type: "function", name: "startSession", inputs: [{ type: "bytes32", name: "h" }], outputs: [], stateMutability: "nonpayable" }], functionName: "startSession", args: [keccak256(SEED)] });
    expect(decodeSubmittedGame(tx(start), receipt([]), 1n)).toBe("not_a_game");
    // No ScoreSubmitted log, a log for someone else, a log from another contract, or a mismatched score.
    expect(decodeSubmittedGame(tx(good), receipt([]), 1n)).toBe("not_a_game");
    expect(decodeSubmittedGame(tx(good), receipt([scoreLog(BOB, 100n, 16)]), 1n)).toBe("not_a_game");
    expect(decodeSubmittedGame(tx(good), receipt([scoreLog(ALICE, 100n, 16, BOB)]), 1n)).toBe("not_a_game");
    expect(decodeSubmittedGame(tx(good), receipt([scoreLog(ALICE, 999n, 16)]), 1n)).toBe("not_a_game");
  });

  it("refuses a score too large to compare exactly", () => {
    const huge = 2n ** 60n;
    expect(decodeSubmittedGame(tx(submitInput(huge, 2048)), receipt([scoreLog(ALICE, huge, 2048)]), 1n)).toBe("out_of_range");
  });
});

describe("reporting results from the device", () => {
  const tx = ("0x" + "cd".repeat(32)) as Hex;
  it("keeps one entry per challenge and transaction, and forgets entries after 72 hours", () => {
    let list = addPending([], { id: "k3J9xQ2mPq7w", txHash: tx, at: T0 }, T0);
    list = addPending(list, { id: "k3J9xQ2mPq7w", txHash: tx.toUpperCase().replace("0X", "0x") as Hex, at: T0 + 1 }, T0 + 1);
    expect(list).toHaveLength(1);
    list = addPending(list, { id: "AAAAAAAAAAAA", txHash: tx, at: T0 + 2 }, T0 + 2);
    expect(list).toHaveLength(2);
    expect(prunePending(list, T0 + PENDING_MAX_AGE_MS + 3)).toEqual([]);
  });
  it("reads only well-formed entries back from storage", () => {
    const good = { id: "k3J9xQ2mPq7w", txHash: tx, at: T0 };
    expect(parsePending(JSON.stringify([good, { id: "bad", txHash: tx, at: 1 }, { id: good.id, txHash: "0x1", at: 1 }, null]))).toEqual([good]);
    expect(parsePending("not json")).toEqual([]);
    expect(parsePending(null)).toEqual([]);
    expect(parsePending('{"id":1}')).toEqual([]);
  });
  it("retries only when the server or Celo is behind, never on a final answer", () => {
    expect(isRetryable(null, undefined)).toBe(true);
    expect(isRetryable(503, "unavailable")).toBe(true);
    expect(isRetryable(409, "game_pending")).toBe(true);
    expect(isRetryable(409, "busy")).toBe(true);
    expect(isRetryable(409, "no_session")).toBe(true);
    for (const [status, code] of [[200, undefined], [409, "taken"], [409, "finished"], [410, "expired"], [400, "wrong_seed"], [403, "own_challenge"], [404, "not_found"]] as const) {
      expect(isRetryable(status, code)).toBe(false);
    }
  });
});
