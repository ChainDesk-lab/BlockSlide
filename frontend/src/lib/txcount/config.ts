/**
 * Onchain transaction count for Season 5, matching the GoodDollar Builders dashboard method:
 * distinct Celo transaction hashes where any registered address is the sender or the recipient
 * (normal transactions, internal transactions and token transfers), counted from SINCE in UTC.
 * Weeks run Sunday to Saturday, UTC.
 */
export const TX_CHAIN_ID = 42220;
export const TX_SINCE_ISO = "2026-11-01T00:00:00Z";
export const TX_SINCE_MS = Date.parse(TX_SINCE_ISO);
export const TX_GOAL = 100_000;
/** How often a steady-state refresh may run. */
export const TX_REFRESH_MS = 10 * 60 * 1000;

/**
 * Registered S5 addresses (lowercase). Each is a deployed contract or a team wallet the app uses:
 * - game proxy (GAME2048_ADDRESS, challenges and streak badges run through it)
 * - Safe: owner of the game, prize wallet, campaign and campus payouts
 * - team/funding wallet (FUNDING_WALLET_ADDRESS)
 * - team/admin wallet (admins.ts)
 * Not included: G$ token, GoodDollar identity and faucet, Flowstate council (not ours).
 */
export const TX_ADDRESSES: readonly string[] = [
  "0xd551317265b9c4d1d453d399d8b8fa0b98d8ceb6", // game proxy
  "0x53c12c3f238f41a57282579ac659a1741375c773", // Safe
  "0xcb6f72152db12546b21ef0dd5f614ca532531838", // team / funding wallet
  "0x6816e23a509a0c8ba9c5877ca5209574e7e5e112", // team / admin wallet
];
