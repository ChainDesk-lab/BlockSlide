// Mocks a Celo wallet and the Game2048 chain reads/writes so a browser can run a full
// start -> play -> submit flow without a funded account. Only the RPC hosts the app uses are answered.
// Every answer is produced from the app's own GAME2048_ABI, so calldata is decoded the same way the contract would.
import type { BrowserContext, Page, Route } from "@playwright/test";
import {
  decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, keccak256, parseTransaction, toFunctionSelector, type Hex,
} from "viem";
import { GAME2048_ABI } from "../../frontend/src/lib/abi";
import { DAILY_REWARD_V8_ABI } from "../../frontend/src/lib/rewardsV8";

export const PLAYER = "0x1111111111111111111111111111111111111111" as const;
export const GAME = "0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6" as const;
const CHAIN_HEX = "0xa4ec"; // Celo mainnet 42220
const RPC_HOSTS = ["forno.celo.org", "rpc.ankr.com"];
const IS_WHITELISTED = toFunctionSelector("isWhitelisted(address)");
const ZERO_WORD = `0x${"0".repeat(64)}` as Hex;

const SCORE_EVENT = GAME2048_ABI.find((i) => i.type === "event" && i.name === "ScoreSubmitted")!;
const STARTED_EVENT = GAME2048_ABI.find((i) => i.type === "event" && i.name === "SessionStarted")!;

type AbiParam = { type: string; components?: readonly AbiParam[] };

/** A zero value for an ABI type, so unmocked reads decode the same way the contract's empty state would. */
function zeroFor(p: AbiParam): unknown {
  const t = p.type;
  const arr = /^(.*)\[(\d*)\]$/.exec(t);
  if (arr) return arr[2] === "" ? [] : Array.from({ length: Number(arr[2]) }, () => zeroFor({ ...p, type: arr[1] }));
  if (t === "tuple") return (p.components ?? []).map((c) => zeroFor(c));
  if (t === "string") return "";
  if (t === "bytes") return "0x";
  if (t === "bool") return false;
  if (t === "address") return "0x0000000000000000000000000000000000000000";
  if (/^bytes\d+$/.test(t)) return `0x${"0".repeat(Number(t.slice(5)) * 2)}`;
  return 0n;
}

/** Encodes a default result for a Game2048 read, from its own ABI outputs. */
function defaultGameResult(functionName: string): Hex | null {
  const item = GAME2048_ABI.find((i) => i.type === "function" && i.name === functionName) as
    | { outputs: readonly AbiParam[] } | undefined;
  if (!item) return null;
  const values = item.outputs.map((o) => zeroFor(o));
  return encodeAbiParameters(item.outputs as AbiParam[], values as never[]) as Hex;
}

// Multicall3 (viem batches reads through it): aggregate3((target, allowFailure, callData)[]) -> (success, returnData)[]
const MULTICALL3_AGGREGATE3 = toFunctionSelector("aggregate3((address,bool,bytes)[])");
const MULTICALL3_GET_ETH_BALANCE = toFunctionSelector("getEthBalance(address)");
const PLAYER_BALANCE_WEI = 100n * 10n ** 18n;
const MULTICALL3_ABI = [{
  type: "function", name: "aggregate3", stateMutability: "payable",
  inputs: [{ name: "calls", type: "tuple[]", components: [
    { name: "target", type: "address" }, { name: "allowFailure", type: "bool" }, { name: "callData", type: "bytes" }] }],
  outputs: [{ name: "returnData", type: "tuple[]", components: [
    { name: "success", type: "bool" }, { name: "returnData", type: "bytes" }] }],
}] as const;

export type ChainCalls = {
  sent: { fn: string; score?: bigint; tile?: number; hash: Hex }[];
  /** While true, receipts are not returned (the transaction looks unconfirmed). Set false to let it confirm. */
  holdReceipts: boolean;
  /** After a submit, this many getSession reads still report the session active (a lagging RPC node). */
  staleActiveReads: number;
  /** The player's on-chain session, as getSession reports it. Tests set it to reproduce a reload. */
  session: { active: boolean; startTime: bigint; seedHash: Hex };
  /** The player's on-chain best score (bestScore). */
  bestScore: bigint;
  /** Today's daily reward progress (dailyProgress). Null answers zeros, as an empty contract would. */
  daily: Record<string, bigint | boolean> | null;
};

/** Installs the fake wallet and the RPC mock on the page. Returns the record of what the app sent. */
export async function installCeloMock(context: BrowserContext): Promise<ChainCalls> {
  const calls: ChainCalls = { sent: [], holdReceipts: false, staleActiveReads: 0, session: { active: false, startTime: 0n, seedHash: ZERO_WORD as Hex }, bestScore: 0n, daily: null };
  let staleLeft = 0;
  const receipts = new Map<Hex, { status: "0x1"; logs: unknown[]; blockNumber: Hex }>();
  let counter = 0;

  const hashFor = () => `0x${(++counter).toString(16).padStart(64, "0")}` as Hex;
  const blockHex = () => `0x${(100_000_000 + counter).toString(16)}` as Hex;

  const answer = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case "eth_chainId": return CHAIN_HEX;
      case "net_version": return "42220";
      case "eth_accounts":
      case "eth_requestAccounts": return [PLAYER];
      case "eth_blockNumber": return blockHex();
      case "eth_gasPrice": return "0x3b9aca00";
      case "eth_maxPriorityFeePerGas": return "0x1";
      case "eth_estimateGas": return "0x61a80";
      case "eth_getTransactionCount": return "0x0";
      // A signed transaction (the minipay/legacy signer): decode it and record it like a wallet send.
      case "eth_sendRawTransaction": {
        const raw = params[0] as Hex | undefined;
        if (typeof raw !== "string") {
          if (process.env.MOCK_LOG) console.log("MOCK-RAW-NOT-STRING", JSON.stringify(params).slice(0, 200));
          return null;
        }
        const parsed = parseTransaction(raw);
        return sendTransaction({ to: (parsed.to ?? GAME) as Hex, data: (parsed.data ?? "0x") as Hex }, keccak256(raw));
      }
      case "eth_getCode": return "0x6080604052";
      case "eth_getBalance": return `0x${PLAYER_BALANCE_WEI.toString(16)}`;
      case "eth_getBlockByNumber": return {
        number: blockHex(), hash: hashFor(), parentHash: hashFor(), timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}`,
        gasLimit: "0x1c9c380", gasUsed: "0x0", baseFeePerGas: "0x3b9aca00", miner: PLAYER, difficulty: "0x0",
        extraData: "0x", logsBloom: `0x${"0".repeat(512)}`, mixHash: ZERO_WORD, nonce: "0x0000000000000000",
        sha3Uncles: ZERO_WORD, stateRoot: ZERO_WORD, receiptsRoot: ZERO_WORD, transactionsRoot: ZERO_WORD,
        size: "0x0", transactions: [], uncles: [],
      };
      case "eth_getTransactionReceipt": {
        const r = calls.holdReceipts ? undefined : receipts.get(params[0] as Hex);
        return r ? { transactionHash: params[0], transactionIndex: "0x0", blockHash: hashFor(), blockNumber: r.blockNumber,
          from: PLAYER, to: GAME, cumulativeGasUsed: "0x5208", gasUsed: "0x5208", effectiveGasPrice: "0x3b9aca00",
          contractAddress: null, logs: r.logs, logsBloom: `0x${"0".repeat(512)}`, status: r.status, type: "0x0" } : null;
      }
      case "eth_getLogs": {
        const topic0 = (params[0] as { topics?: (Hex | null)[] })?.topics?.[0];
        if (calls.holdReceipts) return [];
        const logs = [...receipts.values()].flatMap((r) => r.logs as { topics: Hex[] }[])
          .filter((l) => !topic0 || l.topics[0] === topic0);
        return logs;
      }
      case "eth_call": {
        const { to, data } = params[0] as { to: Hex; data: Hex };
        // viem reads a native balance through Multicall3.getEthBalance when batching is on.
        if (data.startsWith(MULTICALL3_GET_ETH_BALANCE)) return encodeAbiParameters([{ type: "uint256" }], [PLAYER_BALANCE_WEI]);
        if (data.startsWith(MULTICALL3_AGGREGATE3)) {
          const { args } = decodeFunctionData({ abi: MULTICALL3_ABI, data });
          const subs = args[0] as readonly { target: Hex; callData: Hex }[];
          const results = subs.map((c) => {
            const r = answer("eth_call", [{ to: c.target, data: c.callData }]) as Hex | null;
            return { success: r !== null, returnData: (r ?? "0x") as Hex };
          });
          return encodeFunctionResult({ abi: MULTICALL3_ABI, functionName: "aggregate3", result: results });
        }
        if (data.startsWith(IS_WHITELISTED)) return encodeAbiParameters([{ type: "bool" }], [true]);
        // The V8 daily reward read has its own ABI (lib/rewardsV8.ts); answer it from calls.daily when set.
        try {
          const d = decodeFunctionData({ abi: DAILY_REWARD_V8_ABI, data });
          if (d.functionName === "dailyProgress" && calls.daily) {
            return encodeFunctionResult({ abi: DAILY_REWARD_V8_ABI, functionName: "dailyProgress", result: calls.daily as never });
          }
        } catch { /* not the daily read */ }
        try {
          const { functionName } = decodeFunctionData({ abi: GAME2048_ABI, data });
          if (functionName === "bestScore") return encodeFunctionResult({ abi: GAME2048_ABI, functionName, result: calls.bestScore });
          if (functionName === "getSession") {
            const stale = staleLeft > 0;
            if (stale) staleLeft -= 1;
            const shown = stale ? { ...calls.session, active: true, startTime: BigInt(Math.floor(Date.now() / 1000)) } : calls.session;
            return encodeFunctionResult({ abi: GAME2048_ABI, functionName, result: shown });
          }
          if (functionName === "sessions") {
            return encodeFunctionResult({ abi: GAME2048_ABI, functionName, result: [calls.session.active, calls.session.startTime, calls.session.seedHash] });
          }
          const fallback = defaultGameResult(functionName);
          if (fallback) return fallback;
        } catch { /* not a Game2048 read: answered below */ }
        void to;
        return ZERO_WORD;
      }
      default:
        return null;
    }
  };

  const sendTransaction = (tx: { to: Hex; data: Hex }, hashOverride?: Hex): Hex => {
    const hash = hashOverride ?? hashFor();
    let fn = "other";
    let logs: unknown[] = [];
    try {
      const { functionName, args } = decodeFunctionData({ abi: GAME2048_ABI, data: tx.data });
      fn = functionName;
      if (functionName === "startSession") {
        calls.session = { active: true, startTime: BigInt(Math.floor(Date.now() / 1000)), seedHash: args[0] as Hex };
        logs = [{ address: GAME, blockNumber: blockHex(), transactionHash: hash, logIndex: "0x0", data: "0x", removed: false,
          topics: encodeEventTopics({ abi: [STARTED_EVENT], eventName: "SessionStarted", args: { player: PLAYER } }) }];
      } else if (functionName === "submitScore" || functionName === "submitScoreWithUndos") {
        const score = args[0] as bigint; const tile = Number(args[1]);
        calls.session = { active: false, startTime: 0n, seedHash: ZERO_WORD };
        staleLeft = calls.staleActiveReads;
        calls.sent.push({ fn, score, tile, hash });
        logs = [{ address: GAME, blockNumber: blockHex(), transactionHash: hash, logIndex: "0x0", removed: false,
          topics: encodeEventTopics({ abi: [SCORE_EVENT], eventName: "ScoreSubmitted", args: { player: PLAYER } }),
          data: encodeAbiParameters([{ type: "uint256" }, { type: "uint32" }], [score, tile]) }];
      }
    } catch { /* other transaction: no state change */ }
    if (fn !== "submitScore" && fn !== "submitScoreWithUndos") calls.sent.push({ fn, hash });
    if (process.env.MOCK_LOG) console.log("MOCK-SEND", fn, hash.slice(0, 10));
    receipts.set(hash, { status: "0x1", logs, blockNumber: blockHex() });
    return hash;
  };

  // Injected wallet (EIP-1193). Signing methods answer locally; reads go to the routed RPC below.
  await context.addInitScript(({ player }) => {
    const w = window as unknown as { ethereum?: unknown };
    const listeners: Record<string, Array<(...a: unknown[]) => void>> = {};
    w.ethereum = {
      isMetaMask: true,
      on: (e: string, f: (...a: unknown[]) => void) => { (listeners[e] ||= []).push(f); },
      removeListener: (e: string, f: (...a: unknown[]) => void) => { listeners[e] = (listeners[e] || []).filter((x) => x !== f); },
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        if (method === "eth_sendTransaction") {
          const hash = await (window as unknown as { __celoSend: (tx: unknown) => Promise<string> }).__celoSend(params?.[0]);
          return hash;
        }
        if (method === "eth_requestAccounts" || method === "eth_accounts") return [player];
        // Like an injected wallet without eth_signTransaction: the app then falls back to eth_sendTransaction.
        if (method === "eth_signTransaction") throw Object.assign(new Error("Unauthorized"), { code: 4100 });
        const res = await fetch("https://forno.celo.org", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params ?? [] }) });
        return (await res.json()).result;
      },
    };
  }, { player: PLAYER });
  await context.exposeFunction("__celoSend", (tx: { to: Hex; data: Hex }) => sendTransaction(tx));

  await context.route((url) => RPC_HOSTS.some((h) => url.toString().includes(h)), async (route: Route) => {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST, OPTIONS" };
    // Browsers send a CORS preflight before the JSON POST; answer it without a body.
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postDataJSON() as { id: number; method: string; params: unknown[] } | unknown[];
    const one = async (req: { id: number; method: string; params: unknown[] }) => ({
      jsonrpc: "2.0", id: req.id, result: answer(req.method, req.params ?? []) ?? null,
    });
    const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
    if (process.env.MOCK_LOG) {
      const one1 = Array.isArray(body) ? null : body;
      const data = one1?.method === "eth_call" ? (one1.params[0] as { data: Hex }).data : null;
      let fnName = "";
      if (data) { try { fnName = decodeFunctionData({ abi: GAME2048_ABI, data }).functionName; } catch { fnName = data.slice(0, 10); } }
      console.log("RPC", Array.isArray(body) ? body.map((b) => b.method).join(",") : body.method, fnName, Array.isArray(out) ? "[batch]" : JSON.stringify(out.result ?? null).slice(0, 90));
    }
    await route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify(out) });
  });

  return calls;
}

export async function openGame(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "domcontentloaded" });
}
