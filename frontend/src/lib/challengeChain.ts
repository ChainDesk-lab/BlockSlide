/**
 * Challenge facts read from Celo (server side). A challenge's game, an opponent's session and an
 * opponent's result are each checked here before challengeStore.ts records them.
 */
import {
  createPublicClient, decodeEventLog, decodeFunctionData, fallback, http, parseAbi,
  type Address, type Hash, type Hex, type PublicClient,
} from "viem";
import { celo } from "viem/chains";
import { GAME2048_ADDRESS } from "./constants";

export const CHALLENGE_GAME_ABI = parseAbi([
  "function submitScore(uint256 score, uint32 highestTile, uint256 moveCount, bytes32 seed, uint256 comboMoves)",
  "function submitScoreWithUndos(uint256 score, uint32 highestTile, uint256 moveCount, bytes32 seed, uint256 comboMoves, uint256 undosUsed)",
  "event ScoreSubmitted(address indexed player, uint256 score, uint32 highestTile)",
  "function getSession(address player) view returns ((bool active, uint64 startTime, bytes32 seedHash))",
  "function getUsernames(address[] players) view returns (string[] names)",
]);

export interface SubmittedGame {
  /** Lowercase: the wallet that sent submitScore. */
  player: Address;
  seed: Hex;
  score: number;
  highestTile: number;
  moveCount: number;
  undosUsed: number;
  tx: Hash;
  block: number;
  /** Block time, ms. */
  at: number;
}

export type GameTxProblem =
  | "not_found"      // no such transaction
  | "pending"        // not mined yet
  | "reverted"
  | "wrong_contract" // not sent to the game proxy
  | "not_a_game"     // not submitScore / submitScoreWithUndos, or no matching ScoreSubmitted log
  | "out_of_range";  // a score too large to compare exactly

interface TxLike { hash: Hash; from: Address; to: Address | null; input: Hex }
interface ReceiptLike { status: "success" | "reverted"; blockNumber: bigint; logs: ReadonlyArray<{ address: Address; topics: readonly Hex[]; data: Hex }> }

/**
 * A submitted game from its transaction, receipt and block time, or why it isn't one. Pure, so the
 * rules are tested against real encodings without a network.
 */
export function decodeSubmittedGame(
  tx: TxLike, receipt: ReceiptLike, blockTimeSec: bigint, game: Address = GAME2048_ADDRESS,
): SubmittedGame | GameTxProblem {
  if (receipt.status !== "success") return "reverted";
  if (!tx.to || tx.to.toLowerCase() !== game.toLowerCase()) return "wrong_contract";
  let args: readonly unknown[];
  try {
    const call = decodeFunctionData({ abi: CHALLENGE_GAME_ABI, data: tx.input });
    if (call.functionName !== "submitScore" && call.functionName !== "submitScoreWithUndos") return "not_a_game";
    args = call.args as readonly unknown[];
  } catch {
    return "not_a_game";
  }
  const player = tx.from.toLowerCase() as Address;
  // The receipt's own ScoreSubmitted log, from the game, for the sender: the score the game recorded.
  let logged: { score: bigint; highestTile: number } | null = null;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== game.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: CHALLENGE_GAME_ABI, eventName: "ScoreSubmitted", topics: log.topics as [Hex, ...Hex[]], data: log.data });
      if (ev.args.player.toLowerCase() === player) { logged = { score: ev.args.score, highestTile: ev.args.highestTile }; break; }
    } catch { /* another event */ }
  }
  if (!logged) return "not_a_game";
  const [score, highestTile, moveCount, seed, , undosUsed] = args as [bigint, number, bigint, Hex, bigint, bigint | undefined];
  if (logged.score !== score || logged.highestTile !== highestTile) return "not_a_game";
  if (score > BigInt(Number.MAX_SAFE_INTEGER)) return "out_of_range";
  return {
    player,
    seed: seed.toLowerCase() as Hex,
    score: Number(score),
    highestTile: Number(highestTile),
    moveCount: Number(moveCount),
    undosUsed: Number(undosUsed ?? 0n),
    tx: tx.hash.toLowerCase() as Hash,
    block: Number(receipt.blockNumber),
    at: Number(blockTimeSec) * 1000,
  };
}

const RPC_URLS = (process.env.CELO_RPC_URLS || "").split(",").map((u) => u.trim()).filter(Boolean);
let client: PublicClient | null = null;
/** The server's Celo client: CELO_RPC_URLS if set, else forno then Ankr. */
export const challengeRpc = (): PublicClient =>
  (client ??= createPublicClient({
    chain: celo,
    transport: fallback((RPC_URLS.length ? RPC_URLS : ["https://forno.celo.org", "https://rpc.ankr.com/celo"]).map((u) => http(u, { timeout: 8_000 }))),
  }) as PublicClient);

const isNotFound = (e: unknown) => {
  const name = (e as { name?: string })?.name ?? "";
  return /NotFound/.test(name);
};

/** Reads a submitted game from Celo. Throws only when Celo can't be read at all. */
export async function readSubmittedGame(hash: Hash, rpc: PublicClient = challengeRpc()): Promise<SubmittedGame | GameTxProblem> {
  let tx;
  try { tx = await rpc.getTransaction({ hash }); } catch (e) { if (isNotFound(e)) return "not_found"; throw e; }
  if (tx.blockNumber === null || tx.blockNumber === undefined) return "pending";
  let receipt;
  try { receipt = await rpc.getTransactionReceipt({ hash }); } catch (e) { if (isNotFound(e)) return "pending"; throw e; }
  const block = await rpc.getBlock({ blockNumber: receipt.blockNumber });
  return decodeSubmittedGame(tx, receipt, block.timestamp);
}

/** The wallet's on-chain session (the game's getSession). */
export async function readSession(player: Address, rpc: PublicClient = challengeRpc()): Promise<{ active: boolean; startTime: bigint; seedHash: Hex }> {
  return rpc.readContract({ address: GAME2048_ADDRESS, abi: CHALLENGE_GAME_ABI, functionName: "getSession", args: [player] });
}

/** Usernames for the given wallets (lowercase keys; empty names left out). Never throws: names are a nicety. */
export async function readUsernames(players: Address[], rpc: PublicClient = challengeRpc()): Promise<Record<string, string>> {
  const unique = [...new Set(players.map((p) => p.toLowerCase() as Address))];
  if (unique.length === 0) return {};
  try {
    const names = await rpc.readContract({ address: GAME2048_ADDRESS, abi: CHALLENGE_GAME_ABI, functionName: "getUsernames", args: [unique] });
    const out: Record<string, string> = {};
    unique.forEach((p, i) => { const n = names[i]?.trim(); if (n) out[p] = n; });
    return out;
  } catch {
    return {};
  }
}
