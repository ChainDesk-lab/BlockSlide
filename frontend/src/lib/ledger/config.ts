/**
 * The G$ ledger: what BlockSlide paid each player (earned), what players paid the game for Shop
 * items (spent), and what they sent out with Send G$ (withdrawn). Definitions, exactly:
 *
 * Earned
 *   reward    RewardPaid from the game contract (milestone rewards).
 *   prize     G$ Transfer from the prize Safe to a player (race prizes). Transfers from the Safe to
 *             a team wallet or back to itself are funding moves, not prizes (same rule as /api/prizes).
 *   referral  G$ Transfer from an owner wallet, in the transaction of a referral payout request
 *             marked Paid in the admin payouts store, to that request's payout wallet. Credited to
 *             the inviter who made the request.
 * Spent       pricePaid from ShieldPurchased, XpBoostPurchased, UndoPurchased and CosmeticPurchased.
 *             Older events (before the V6 upgrade) carry no price: the contract's price at that block
 *             is used instead.
 * Withdrawn   A Send G$ transfer made in the app, recorded by the app with its transaction hash and
 *             checked on Celo (a G$ Transfer from the player, to the recipient, for the exact amount).
 *             Transfers made outside the app are never counted.
 * UBI         The 5% UBI contribution is reserved as a fourth figure; it isn't counted yet.
 *
 * Totals leave out the team's own wallets (config/admins.ts); per-player figures still show them.
 * Every on-chain event is counted once, keyed by its block number and log index.
 */
import { toEventSelector } from "viem";
import { GAME_ADDRESS, GDOLLAR_ADDRESS, GENESIS_BLOCK, blockToUnix } from "../stats/config";
import { PRIZE_WALLET, PRIZE_WALLET_FROM_BLOCK } from "../../config/prizePayouts";

export { GAME_ADDRESS, GDOLLAR_ADDRESS, GENESIS_BLOCK, PRIZE_WALLET };

/** The prize Safe holds no G$ before this block, so its transfers are only read from here on. */
export const PRIZE_FROM_BLOCK = Number(PRIZE_WALLET_FROM_BLOCK);

/** Season 5 totals count from 17 Nov 2026 00:00 UTC. */
export const SEASON5_START = "2026-11-17T00:00:00Z";
/** The first block at or after SEASON5_START (Celo: one block per second; checked against the chain). */
export const SEASON5_START_BLOCK = 82_972_842;

export const TOPICS = {
  rewardPaid: toEventSelector("event RewardPaid(address,uint32,uint256)"),
  shieldV6: toEventSelector("event ShieldPurchased(address,uint256,uint256)"),
  shieldLegacy: toEventSelector("event ShieldPurchased(address,uint256)"),
  boostV6: toEventSelector("event XpBoostPurchased(address,uint8,uint64,uint256)"),
  boostLegacy: toEventSelector("event XpBoostPurchased(address,uint8,uint64)"),
  undo: toEventSelector("event UndoPurchased(address,uint256,uint256)"),
  cosmetic: toEventSelector("event CosmeticPurchased(address,uint256,uint256)"),
  transfer: toEventSelector("event Transfer(address,address,uint256)"),
} as const;

/** The game-contract events the ledger reads (topic0 values for one eth_getLogs). */
export const GAME_TOPICS = [
  TOPICS.rewardPaid, TOPICS.shieldV6, TOPICS.shieldLegacy, TOPICS.boostV6, TOPICS.boostLegacy, TOPICS.undo, TOPICS.cosmetic,
];

export const addressTopic = (address: string) => `0x${address.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;

/** ISO date (UTC) of a block. */
export const blockDay = (block: number) => new Date(blockToUnix(block) * 1000).toISOString().slice(0, 10);
