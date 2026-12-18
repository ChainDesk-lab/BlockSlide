import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  fallback,
  http,
  type PublicClient,
} from "viem";
import { celo } from "viem/chains";
import { GAME2048_ABI } from "./abi";
import { GAME2048_ADDRESS } from "./constants";
import { classifyTxError } from "./txErrors";

/**
 * Recovery for score submits and reward claims that were sent but whose outcome the app did not see.
 * The chain is the source of truth: before declaring a failure, read the receipt, the ScoreSubmitted
 * log and the session; before resending, check whether the first transaction already landed.
 */

/** How long the UI waits on a receipt before it says "Still confirming on Celo. Check again". */
export const CONFIRM_CAP_MS = 60_000;
/** A pending record older than this, with no proof on-chain, is treated as dropped. */
export const STALE_PENDING_MS = 10 * 60_000;

export type SubmitStageName = "simulate" | "sign" | "send" | "receipt" | "check" | "claim";

const STAGE_CODE: Record<SubmitStageName, string> = {
  simulate: "SIM",
  sign: "SIG",
  send: "SND",
  receipt: "RCP",
  check: "CHK",
  claim: "CLM",
};

export type PendingTx = {
  kind: "submit" | "claim";
  hash: `0x${string}`;
  sentAt: number;
  /** Block number before the send; ScoreSubmitted is searched from here. Null if unknown. */
  fromBlock: string | null;
  /** Submit only: what the score was, so the log can prove it landed. */
  score?: string;
  highestTile?: number;
};

export type ChainEvidence = {
  receipt: "success" | "reverted" | "missing";
  scoreLogged: boolean;
  /** null when the session read failed. */
  sessionActive: boolean | null;
};

export type Settled =
  | { verdict: "saved" }
  | { verdict: "reverted"; reason: string | null }
  | { verdict: "unconfirmed" }
  | { verdict: "not_saved_open" }
  | { verdict: "not_saved_closed" };

/** Name of the custom error a transaction reverted with, or null if it can't be decoded. */
export function revertNameOf(error: unknown): string | null {
  if (error instanceof BaseError) {
    const r = error.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (r) return (r as { data?: { errorName?: string } }).data?.errorName ?? "Reverted";
  }
  return null;
}

/** Message text across the error and its causes, for matching names like NothingToClaim. */
export function errorText(error: unknown): string {
  const parts: string[] = [];
  let e: unknown = error;
  for (let i = 0; i < 8 && e && typeof e === "object"; i++) {
    const rec = e as { message?: unknown; shortMessage?: unknown; name?: unknown };
    for (const v of [rec.message, rec.shortMessage, rec.name]) if (typeof v === "string") parts.push(v);
    e = (e as { cause?: unknown }).cause;
  }
  return parts.join(" | ");
}

/** A short code the player can read back to support: stage + failure kind, e.g. RCP-RECEIPT_TIMEOUT. */
export function errorCodeFor(stage: SubmitStageName, error: unknown): string {
  const kind = revertNameOf(error) ?? classifyTxError(error).toUpperCase();
  return `${STAGE_CODE[stage]}-${kind.replace(/[^A-Za-z0-9_]/g, "").slice(0, 24).toUpperCase()}`;
}

/** Claim said there was nothing left to claim: a double tap after the first claim already paid out. */
export function isNothingToClaim(error: unknown): boolean {
  return /NothingToClaim/.test(errorText(error)) || revertNameOf(error) === "NothingToClaim";
}

/** Decide the outcome from what the chain shows. Pure, so the rules are testable. */
export function verdictFor(ev: ChainEvidence, ageMs: number): Settled {
  if (ev.receipt === "success" || ev.scoreLogged) return { verdict: "saved" };
  if (ev.receipt === "reverted") return { verdict: "reverted", reason: null };
  if (ageMs < STALE_PENDING_MS) return { verdict: "unconfirmed" };
  return ev.sessionActive === false ? { verdict: "not_saved_closed" } : { verdict: "not_saved_open" };
}

/**
 * Settle a sent transaction. `known` is a receipt status the caller already has; a success is trusted without
 * a second read, because the RPC the recovery client uses may be a block behind.
 */
export async function settle(
  client: PublicClient,
  address: `0x${string}`,
  pending: PendingTx,
  known: "success" | "reverted" | null,
  ageMs: number,
): Promise<Settled> {
  if (known === "success") return { verdict: "saved" };
  const ev = await readEvidence(client, address, pending);
  const settled = verdictFor(known === "reverted" && ev.receipt !== "success" ? { ...ev, receipt: "reverted" } : ev, ageMs);
  if (settled.verdict === "reverted") return { verdict: "reverted", reason: await revertReason(client, pending.hash) };
  return settled;
}

/** Reads what the chain says about a sent transaction. Failed reads count as "missing", never as proof. */
export async function readEvidence(client: PublicClient, address: `0x${string}`, pending: PendingTx): Promise<ChainEvidence> {
  const receipt = await client
    .getTransactionReceipt({ hash: pending.hash })
    .then((r) => (r.status === "reverted" ? "reverted" : "success") as ChainEvidence["receipt"])
    .catch(() => "missing" as ChainEvidence["receipt"]);

  let scoreLogged = false;
  if (pending.kind === "submit" && pending.score !== undefined && pending.highestTile !== undefined && pending.fromBlock !== null) {
    const logs = await client
      .getContractEvents({
        address: GAME2048_ADDRESS,
        abi: GAME2048_ABI,
        eventName: "ScoreSubmitted",
        args: { player: address },
        fromBlock: BigInt(pending.fromBlock),
        toBlock: "latest",
      })
      .catch(() => null);
    scoreLogged = !!logs?.some(
      (l) => l.args.score?.toString() === pending.score && Number(l.args.highestTile) === pending.highestTile,
    );
  }

  const sessionActive = await client
    .readContract({ address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "getSession", args: [address] })
    .then((s) => (s as { active: boolean }).active)
    .catch(() => null);

  return { receipt, scoreLogged, sessionActive };
}

/**
 * Why a reverted transaction reverted, by replaying it at the parent block. Null if it can't be replayed
 * (the state may have moved on); the revert itself is still certain.
 */
export async function revertReason(client: PublicClient, hash: `0x${string}`): Promise<string | null> {
  try {
    const tx = await client.getTransaction({ hash });
    if (!tx.blockNumber) return null;
    await client.call({ account: tx.from, to: tx.to ?? undefined, data: tx.input, value: tx.value, blockNumber: tx.blockNumber - 1n });
    return null; // replay succeeded: the state at the parent block no longer reproduces the revert
  } catch (e) {
    return revertNameOf(e) ?? (errorText(e).slice(0, 80) || null);
  }
}

/**
 * Waits for a receipt, but no longer than `ms`. Resolves with the receipt status or null when the wait ends
 * without an answer (timeout or RPC error). Never throws, so callers decide what null means.
 */
export async function waitForReceiptCapped(
  client: { waitForTransactionReceipt(args: { hash: `0x${string}`; timeout?: number }): Promise<{ status: string }> },
  hash: `0x${string}`,
  ms: number = CONFIRM_CAP_MS,
): Promise<"success" | "reverted" | null> {
  try {
    const r = await client.waitForTransactionReceipt({ hash, timeout: ms });
    return r.status === "reverted" ? "reverted" : "success";
  } catch {
    return null;
  }
}

let recovery: PublicClient | null = null;
/** A second, independent read path for recovery checks, so one slow RPC can't decide the outcome. */
export function recoveryClient(): PublicClient {
  recovery ??= createPublicClient({
    chain: celo,
    transport: fallback([http("https://forno.celo.org", { timeout: 8_000 }), http("https://rpc.ankr.com/celo", { timeout: 8_000 })]),
  }) as PublicClient;
  return recovery;
}

// ── Durable pending record (per wallet, per kind) ─────────────────────────────

const pendingKey = (kind: PendingTx["kind"], address: string) => `blockslide_pending_${kind}_${address.toLowerCase()}`;

export function savePending(address: string, pending: PendingTx): void {
  try { localStorage.setItem(pendingKey(pending.kind, address), JSON.stringify(pending)); } catch { /* storage full or blocked */ }
}

export function loadPending(kind: PendingTx["kind"], address: string): PendingTx | null {
  try {
    const raw = localStorage.getItem(pendingKey(kind, address));
    if (!raw) return null;
    const p = JSON.parse(raw) as PendingTx;
    return p && typeof p.hash === "string" && typeof p.sentAt === "number" ? p : null;
  } catch {
    return null;
  }
}

export function clearPending(kind: PendingTx["kind"], address: string): void {
  try { localStorage.removeItem(pendingKey(kind, address)); } catch { /* ignore */ }
}

export const STILL_CONFIRMING_TITLE = "Still confirming on Celo. Check again";
