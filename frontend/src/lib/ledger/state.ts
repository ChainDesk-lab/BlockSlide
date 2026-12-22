/**
 * The stored ledger and the pure functions that grow it. Definitions: ./config.ts.
 *
 * Chain events (rewards, prizes, purchases) live in one aggregate with a scan checkpoint, like the
 * stats aggregate. Every entry is keyed by `block:logIndex` and is only ever added if its key is new,
 * so a range that is read twice (a retry, or the re-read sweep that fills logs a public RPC missed)
 * can never count an event twice.
 */
import { GAME_ADDRESS, GDOLLAR_ADDRESS, GENESIS_BLOCK, PRIZE_WALLET, TOPICS, addressTopic } from "./config";

export const LEDGER_VERSION = 1;

export type EarnSource = "reward" | "prize" | "referral" | "daily";
/** Campaign (feedback bounty, X) and campus ambassador payouts: team outreach, not earned by players. */
export type PayoutKind = "campaign" | "campus";
export type LedgerKind = EarnSource | PayoutKind | "spent" | "withdrawn" | "ubi";
export type ShopItem = "shield" | "boost" | "undo" | "cosmetic";

export interface LedgerEntry {
  kind: LedgerKind;
  /** The player it counts for, lowercase. For a referral payout: the inviter who requested it. For a campaign or campus payout: the wallet paid. */
  player: string;
  /** G$ in wei, as a decimal string. */
  wei: string;
  block: number;
  tx: string | null;
  /** Purchases: what was bought. */
  item?: ShopItem;
  /** Purchases: the event's own pricePaid, or the contract's price at that block (events without one). */
  price?: "event" | "contract";
  /** Referral: the wallet that was paid. Withdrawal: the recipient. */
  to?: string;
}

export interface LedgerState {
  version: number;
  genesisBlock: number;
  /** Last block read, inclusive. */
  checkpointBlock: number;
  /** The chain head at the last scan: the ledger is complete when checkpointBlock reaches it. */
  headSeen?: number;
  updatedAt: string;
  /** `block:logIndex` -> entry, for the chain-read kinds (reward, prize, spent). */
  entries: Record<string, LedgerEntry>;
  /**
   * Backfill of the events added after the first scan (NEW_KIND_TOPICS), from NEW_KINDS_FROM_BLOCK up to the
   * checkpoint. `cursor` is the next block to read; once it passes the checkpoint, forward scans cover them.
   */
  newKinds?: { cursor: number };
  /**
   * Re-read of blocks already scanned, a few chunks per refresh once the scan has caught up. Public
   * Celo RPCs sometimes answer a historical range with an empty list; a re-read adds any log missed
   * that way (keys make it impossible to add one twice).
   */
  sweep?: { cursor: number; passes: number };
}

/** A log as read from eth_getLogs, numbers decoded. */
export interface ChainLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: number;
  logIndex: number;
  transactionHash: string | null;
}

export const entryKey = (block: number, logIndex: number) => `${block}:${logIndex}`;

export function emptyLedger(): LedgerState {
  return { version: LEDGER_VERSION, genesisBlock: GENESIS_BLOCK, checkpointBlock: GENESIS_BLOCK - 1, updatedAt: new Date(0).toISOString(), entries: {} };
}

/** The contract getter that held a legacy purchase's price. */
export type PriceGetter = "shieldPrice" | "boost2xPrice" | "boost5xPrice";

export type Classified =
  | { kind: "reward" | "prize" | "daily" | "ubi"; player: string; wei: bigint }
  | { kind: "spent"; player: string; item: ShopItem; wei: bigint; price: "event" }
  /** A purchase event from before the V6 upgrade: no price in it. */
  | { kind: "spent"; player: string; item: ShopItem; wei: null; getter: PriceGetter };

const word = (data: string, n: number): bigint | null => {
  const hex = (data ?? "").replace(/^0x/, "");
  if (hex.length < 64 * (n + 1)) return null;
  return BigInt("0x" + hex.slice(64 * n, 64 * (n + 1)));
};
const topicAddress = (t: string | undefined) => (t && /^0x0{24}[0-9a-fA-F]{40}$/.test(t) ? `0x${t.slice(26)}`.toLowerCase() : null);

/**
 * What a log means for the ledger, or null if it isn't a ledger event. `excluded` holds the
 * recipients whose transfers from the prize Safe are not prizes (team wallets and the Safe itself).
 */
export function classifyLog(log: ChainLog, excluded: ReadonlySet<string>): Classified | null {
  const address = log.address.toLowerCase();
  const t0 = log.topics[0]?.toLowerCase();

  if (address === GDOLLAR_ADDRESS.toLowerCase()) {
    if (t0 !== TOPICS.transfer || log.topics[1]?.toLowerCase() !== addressTopic(PRIZE_WALLET)) return null;
    const to = topicAddress(log.topics[2]);
    const wei = word(log.data, 0);
    if (!to || wei === null || wei <= 0n || excluded.has(to)) return null;
    return { kind: "prize", player: to, wei };
  }
  if (address !== GAME_ADDRESS.toLowerCase()) return null;

  const player = topicAddress(log.topics[1]);
  if (!player) return null;
  switch (t0) {
    case TOPICS.rewardPaid: {
      const wei = word(log.data, 1); // [milestone, amount]
      return wei !== null && wei > 0n ? { kind: "reward", player, wei } : null;
    }
    case TOPICS.shieldV6: { // [count, pricePaid]
      const wei = word(log.data, 1);
      return wei === null ? null : { kind: "spent", player, item: "shield", wei, price: "event" };
    }
    case TOPICS.boostV6: { // [multiplier, expiry, pricePaid]
      const wei = word(log.data, 2);
      return wei === null ? null : { kind: "spent", player, item: "boost", wei, price: "event" };
    }
    case TOPICS.undo: { // [quantity, pricePaid (total)]
      const wei = word(log.data, 1);
      return wei === null ? null : { kind: "spent", player, item: "undo", wei, price: "event" };
    }
    case TOPICS.cosmetic: { // itemId indexed; [pricePaid]
      const wei = word(log.data, 0);
      return wei === null ? null : { kind: "spent", player, item: "cosmetic", wei, price: "event" };
    }
    case TOPICS.dailyPaid:      // [day, amount]
    case TOPICS.dailyClaimed: { // [count, amount]
      const wei = word(log.data, 1);
      return wei !== null && wei > 0n ? { kind: "daily", player, wei } : null;
    }
    case TOPICS.ubi: { // [itemId, quantity, amountPaid, contribution]; buyer indexed
      const wei = word(log.data, 3);
      return wei !== null && wei > 0n ? { kind: "ubi", player, wei } : null;
    }
    case TOPICS.shieldLegacy:
      return { kind: "spent", player, item: "shield", wei: null, getter: "shieldPrice" };
    case TOPICS.boostLegacy: { // [multiplier, expiry]
      const multiplier = word(log.data, 0);
      if (multiplier !== 2n && multiplier !== 5n) return null;
      return { kind: "spent", player, item: "boost", wei: null, getter: multiplier === 2n ? "boost2xPrice" : "boost5xPrice" };
    }
    default:
      return null;
  }
}

/** Contract prices for legacy purchases, by entry key, resolved by the caller before applying. */
export type LegacyPrices = ReadonlyMap<string, bigint>;

/**
 * Adds the ledger events among `logs` that aren't in the ledger yet. A legacy purchase needs its
 * price in `prices`; if it's missing this throws, so the caller never advances past an event it
 * couldn't price. Returns how many entries were added.
 */
export function addChainLogs(state: LedgerState, logs: readonly ChainLog[], excluded: ReadonlySet<string>, prices: LegacyPrices = new Map()): number {
  let added = 0;
  for (const log of logs) {
    const key = entryKey(log.blockNumber, log.logIndex);
    if (state.entries[key]) continue;
    const c = classifyLog(log, excluded);
    if (!c) continue;
    let wei = c.wei;
    let price: LedgerEntry["price"];
    if (c.kind === "spent") {
      if (c.wei === null) {
        const p = prices.get(key);
        if (p === undefined) throw new Error(`no contract price for the purchase at ${key}`);
        wei = p;
        price = "contract";
      } else {
        price = "event";
      }
    }
    const entry: LedgerEntry = { kind: c.kind, player: c.player, wei: (wei as bigint).toString(), block: log.blockNumber, tx: log.transactionHash };
    if (c.kind === "spent") { entry.item = c.item; entry.price = price; }
    state.entries[key] = entry;
    added += 1;
  }
  return added;
}

/** Legacy purchases among `logs` that still need a price: key, block and getter. */
export function legacyPurchases(state: LedgerState, logs: readonly ChainLog[], excluded: ReadonlySet<string>) {
  const out: Array<{ key: string; block: number; getter: PriceGetter }> = [];
  for (const log of logs) {
    const key = entryKey(log.blockNumber, log.logIndex);
    if (state.entries[key]) continue;
    const c = classifyLog(log, excluded);
    if (c?.kind === "spent" && c.wei === null) out.push({ key, block: log.blockNumber, getter: c.getter });
  }
  return out;
}

/** Applies one scanned range: its logs, then the checkpoint (never moved backwards). */
export function applyRange(state: LedgerState, logs: readonly ChainLog[], toBlock: number, excluded: ReadonlySet<string>, prices?: LegacyPrices): number {
  const added = addChainLogs(state, logs, excluded, prices);
  if (toBlock > state.checkpointBlock) state.checkpointBlock = toBlock;
  state.updatedAt = new Date().toISOString();
  return added;
}
