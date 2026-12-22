/**
 * Etherscan API V2 client for the transaction count (chainid=42220). The key is read from the
 * environment by the caller and is never logged or put in an error message.
 */
export const ETHERSCAN_V2 = "https://api.etherscan.io/v2/api";

export type ExplorerErrorCode = "key_missing" | "key_invalid" | "plan" | "rate_limit" | "unavailable";

export class ExplorerError extends Error {
  readonly code: ExplorerErrorCode;
  constructor(code: ExplorerErrorCode, message: string) {
    super(message);
    this.name = "ExplorerError";
    this.code = code;
  }
}

export type TxAction = "txlist" | "txlistinternal" | "tokentx";
export const TX_ACTIONS: readonly TxAction[] = ["txlist", "txlistinternal", "tokentx"];

export interface TxRow { hash: string; from: string; to: string; blockNumber: number; timeStamp: number }

/** A page of records holds at most this many; Etherscan allows page × offset ≤ 10,000 per query. */
export const PAGE_SIZE = 1000;
const MAX_RECORDS = 10_000;

/** Turns an Etherscan error answer into a plain-language code. `key` is removed from any text. */
export function classifyError(text: string, key: string | undefined, context = ""): ExplorerError {
  const safe = key ? text.split(key).join("[key]") : text;
  const where = context ? ` (${context})` : "";
  if (/rate limit|API Limit reached|limit reached/i.test(safe)) {
    return new ExplorerError("rate_limit", `Etherscan's request limit was reached${where}. Counts keep their last good figures until the next refresh.`);
  }
  if (/invalid api key/i.test(safe)) return new ExplorerError("key_invalid", `The Etherscan API key was rejected${where}.`);
  if (/free api access|not supported|upgrade your|plan/i.test(safe)) {
    return new ExplorerError("plan", `The Etherscan plan for this key does not cover Celo (chain 42220)${where}.`);
  }
  return new ExplorerError("unavailable", `Etherscan returned an error${where}: ${safe.slice(0, 160)}`);
}

export interface ExplorerOptions {
  apiKey: string | undefined;
  chainId: number;
  fetchImpl?: typeof fetch;
  /** Pause before each call (rate limit). */
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class EtherscanClient {
  private readonly opts: Required<Omit<ExplorerOptions, "apiKey">> & { apiKey: string | undefined };
  private calls = 0;
  /** Number of HTTP calls made by this client. */
  get callCount(): number { return this.calls; }
  constructor(options: ExplorerOptions) {
    this.opts = {
      apiKey: options.apiKey,
      chainId: options.chainId,
      fetchImpl: options.fetchImpl ?? fetch,
      delayMs: options.delayMs ?? 350,
      sleep: options.sleep ?? defaultSleep,
    };
  }

  private async call(params: Record<string, string | number>): Promise<unknown> {
    const key = this.opts.apiKey;
    if (!key) throw new ExplorerError("key_missing", "EXPLORER_API_KEY is not set, so transaction counts can't be refreshed.");
    await this.opts.sleep(this.opts.delayMs);
    this.calls++;
    const qs = new URLSearchParams({ chainid: String(this.opts.chainId), apikey: key });
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
    let res: Response;
    try {
      res = await this.opts.fetchImpl(`${ETHERSCAN_V2}?${qs.toString()}`, { cache: "no-store" });
    } catch {
      throw new ExplorerError("unavailable", "Etherscan could not be reached.");
    }
    if (!res.ok) throw new ExplorerError("unavailable", `Etherscan returned HTTP ${res.status}.`);
    try {
      return await res.json();
    } catch {
      throw new ExplorerError("unavailable", "Etherscan sent an answer that could not be read.");
    }
  }

  /** The records one query returns. "No transactions found" is an empty list, not an error. */
  private async page(params: Record<string, string | number>): Promise<unknown[]> {
    const body = (await this.call(params)) as { status?: string; message?: string; result?: unknown };
    if (body.status === "1" && Array.isArray(body.result)) return body.result;
    if (Array.isArray(body.result) && body.result.length === 0) return [];
    if (/no transactions found/i.test(String(body.message ?? ""))) return [];
    throw classifyError(String(typeof body.result === "string" ? body.result : body.message ?? "unknown error"), this.opts.apiKey, String(params.action));
  }

  private toRow(r: Record<string, unknown>): TxRow {
    return {
      hash: String(r.hash ?? "").toLowerCase(),
      from: String(r.from ?? "").toLowerCase(),
      to: String(r.to ?? "").toLowerCase(),
      blockNumber: Number(r.blockNumber),
      timeStamp: Number(r.timeStamp),
    };
  }

  /**
   * Every record of one kind for one address in [startBlock, endBlock]. A block range that holds
   * more than MAX_RECORDS is split in half and each half is read in full.
   */
  async list(action: TxAction, address: string, startBlock: number, endBlock: number): Promise<TxRow[]> {
    const rows: TxRow[] = [];
    for (let page = 1; page * PAGE_SIZE <= MAX_RECORDS; page++) {
      const batch = await this.page({
        module: "account", action, address, startblock: startBlock, endblock: endBlock,
        page, offset: PAGE_SIZE, sort: "asc",
      });
      rows.push(...batch.map((r) => this.toRow(r as Record<string, unknown>)));
      if (batch.length < PAGE_SIZE) return rows;
    }
    if (endBlock <= startBlock) throw new ExplorerError("unavailable", "Too many records in one block to read in full.");
    const mid = Math.floor((startBlock + endBlock) / 2);
    return [...(await this.list(action, address, startBlock, mid)), ...(await this.list(action, address, mid + 1, endBlock))];
  }

  /** The first block at or after (or the last block at or before) a time, in ms. */
  async blockAt(ms: number, closest: "before" | "after"): Promise<number> {
    const body = (await this.call({ module: "block", action: "getblocknobytime", timestamp: Math.floor(ms / 1000), closest })) as { status?: string; result?: unknown; message?: string };
    const n = Number(body.result);
    if (body.status !== "1" || !Number.isSafeInteger(n)) {
      throw classifyError(String(body.result ?? body.message ?? "unknown error"), this.opts.apiKey, "getblocknobytime");
    }
    return n;
  }

  /** The chain's latest block number. */
  async headBlock(): Promise<number> {
    const body = (await this.call({ module: "proxy", action: "eth_blockNumber" })) as { result?: unknown };
    const n = typeof body.result === "string" ? parseInt(body.result, 16) : NaN;
    if (!Number.isSafeInteger(n)) throw new ExplorerError("unavailable", "Etherscan did not return the latest block.");
    return n;
  }
}
