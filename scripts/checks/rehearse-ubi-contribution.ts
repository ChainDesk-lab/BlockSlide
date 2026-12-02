/**
 * Rehearse the Game2048 UBI-contribution upgrade on a LOCAL FORK of Celo mainnet, in the release order:
 *
 *   a. the current owner transfers ownership of the proxy to the team Safe;
 *   b. the new implementation is deployed with ubiRecipient = GoodDollar's UBIScheme;
 *   c. the Safe calls upgradeToAndCall(newImpl, 0x);
 *   d. for 5 real players, XP, streaks, credits, usernames and every other per-player field read through the
 *      proxy are unchanged, and so are the shop prices and the treasury balance;
 *   e. a real player buys one item of each type: they pay exactly the listed price, 5% reaches the
 *      UBIScheme, 95% stays in the contract, and UbiContribution is emitted.
 *
 * Nothing is broadcast. The owner, the Safe and the player are impersonated inside Hardhat's simulator, and
 * the fork is discarded on exit. The only fork-only edits are CELO gas top-ups, when an impersonated account
 * has too little CELO to pay for gas (reported; they never touch G$).
 *
 *   CELO_FORK_URL=<archive rpc> npx hardhat run --build-profile production \
 *     scripts/checks/rehearse-ubi-contribution.ts
 *
 * Optional: FORK_BLOCK=<number> (default: the RPC's latest block), REPORT=<path> (writes a JSON report).
 * Exits non-zero if any check fails.
 */
import hre, { network } from "hardhat";
import { writeFileSync } from "node:fs";
import {
  createPublicClient,
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";

const PROXY: Address = "0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6";
const G_DOLLAR: Address = "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A";
const UBI_SCHEME: Address = "0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1"; // GoodDollar production UBIScheme (Celo)
const OWNER: Address = "0xcb6f72152DB12546b21ef0dD5F614Ca532531838"; // current proxy owner
const SAFE: Address = "0x53C12c3F238F41a57282579aC659A1741375C773"; // team Safe (SafeL2 1.5.0, 2 of 3)
const IMPL_SLOT: Hex = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const UBI_BPS = 500n;

// Five real players, chosen on 28 Nov 2026 (block 83,985,088) for the spread of their state.
const PLAYERS: { name: string; address: Address }[] = [
  { name: "1234", address: "0x00C8279d4B7289b386b60B516151aD54c0cb26C7" }, // top XP, shields, 2x boost, all cosmetics
  { name: "Boloooo", address: "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247" }, // shields, all cosmetics
  { name: "Champee_01", address: "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4" }, // shields, 2x boost; the buyer in step e
  { name: "dominicbethrand001", address: "0xE80977C8C3EAf8280e8e78bb4fF6F31BaED7c21D" }, // 3-day streak
  { name: "Soso", address: "0xcb6f72152DB12546b21ef0dD5F614Ca532531838" }, // undo credits, a referral (also the owner)
];
const BUYER: Address = "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4"; // Champee_01: holds enough G$, owns no cosmetics
const COSMETIC_IDS = [1n, 2n, 3n, 4n, 5n]; // the live catalog (ids 0-40 probed on 28 Nov 2026)

const gameAbi = parseAbi([
  "function owner() view returns (address)",
  "function transferOwnership(address newOwner)",
  "function upgradeToAndCall(address newImplementation, bytes data) payable",
  "function proxiableUUID() view returns (bytes32)",
  "function initialize(address _gDollar, address _identity)",
  "function gDollar() view returns (address)",
  "function identity() view returns (address)",
  "function ubiRecipient() view returns (address)",
  "function UBI_CONTRIBUTION_BPS() view returns (uint256)",
  "function ubiContributionFor(uint256 amount) pure returns (uint256)",
  "function shieldPrice() view returns (uint256)",
  "function boost2xPrice() view returns (uint256)",
  "function boost5xPrice() view returns (uint256)",
  "function undoPrice() view returns (uint256)",
  "function leaderboardSeeded() view returns (bool)",
  "function getLeaderboard() view returns ((address player, uint256 score, uint32 highestTile)[10])",
  "function getCosmeticItem(uint256 itemId) view returns ((uint256 price, bool exists))",
  "function xp(address) view returns (uint256)",
  "function streakCount(address) view returns (uint256)",
  "function lastPlayTimestamp(address) view returns (uint256)",
  "function shieldCount(address) view returns (uint256)",
  "function undoCredits(address) view returns (uint256)",
  "function usernames(address) view returns (string)",
  "function getXpBoost(address) view returns ((uint8 multiplier, uint64 expiry))",
  "function bestScore(address) view returns (uint256)",
  "function bestTile(address) view returns (uint32)",
  "function claimedMilestones(address) view returns (uint8)",
  "function referrerOf(address) view returns (address)",
  "function referralCount(address) view returns (uint256)",
  "function getSession(address) view returns ((bool active, uint64 startTime, bytes32 seedHash))",
  "function cosmeticsOwned(address, uint256) view returns (bool)",
  "function buyStreakShield()",
  "function buyXpBoost(uint8 multiplier)",
  "function buyUndoMove(uint256 quantity)",
  "function buyCosmetic(uint256 itemId)",
  "event Upgraded(address indexed implementation)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  "event UbiContribution(address indexed buyer, uint8 indexed item, uint256 itemId, uint256 quantity, uint256 amountPaid, uint256 contribution, address indexed recipient)",
  "error OwnableUnauthorizedAccount(address account)",
  "error InvalidInitialization()",
]);
const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  // G$ is a Superfluid SuperToken: balanceOf of an account with a stream changes every second (also on a
  // fork's clock), so wallet balances are compared at a pinned timestamp instead.
  "function realtimeBalanceOf(address account, uint256 timestamp) view returns (int256 availableBalance, uint256 deposit, uint256 owedDeposit)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

// ─── Report ─────────────────────────────────────────────────────────────────

type Check = { step: string; name: string; pass: boolean; detail: string };
const checks: Check[] = [];
function check(step: string, name: string, pass: boolean, detail = ""): boolean {
  checks.push({ step, name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  [${step}] ${name}${detail ? ` (${detail})` : ""}`);
  return pass;
}
const json = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
const g$ = (wei: bigint) => {
  const s = wei.toString().padStart(19, "0");
  const frac = s.slice(-18).replace(/0+$/, "");
  return `${s.slice(0, -18)}${frac ? "." + frac : ""} G$`;
};
const same = (a: Address, b: Address) => getAddress(a) === getAddress(b);

// ─── Fork ───────────────────────────────────────────────────────────────────

const FORK_URL = process.env.CELO_FORK_URL;
if (!FORK_URL) throw new Error("Set CELO_FORK_URL to an archive RPC, e.g. https://rpc.ankr.com/celo");
const forkBlock = process.env.FORK_BLOCK
  ? BigInt(process.env.FORK_BLOCK)
  : await createPublicClient({ transport: http(FORK_URL) }).getBlockNumber();
const { viem, networkHelpers } = await network.create({
  network: "hardhatOp",
  override: { chainId: 42220, forking: { url: FORK_URL, blockNumber: Number(forkBlock) } },
});
const pc = await viem.getPublicClient();
const game = { address: PROXY, abi: gameAbi } as const;
const forkTime = (await pc.getBlock({ blockNumber: forkBlock })).timestamp;
const implAt = async () => getAddress(`0x${(await pc.getStorageAt({ address: PROXY, slot: IMPL_SLOT }))!.slice(26)}`);
const liveImpl = await implAt();
console.log(`Fork of Celo mainnet at block ${forkBlock} (${new Date(Number(forkTime) * 1000).toISOString()}), RPC ${new URL(FORK_URL).host}`);
console.log(`Live implementation ${liveImpl}\n`);

const balance = (a: Address) => pc.readContract({ address: G_DOLLAR, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const topUps: string[] = [];
async function impersonateWithGas(who: Address, label: string) {
  await networkHelpers.impersonateAccount(who);
  const celo = await pc.getBalance({ address: who });
  if (celo < 10n ** 17n) {
    await networkHelpers.setBalance(who, 10n ** 18n);
    topUps.push(`${label} ${who}: had ${celo} wei CELO, set to 1 CELO for gas`);
  }
  return viem.getWalletClient(who);
}
async function receiptOf(hash: Hex): Promise<TransactionReceipt> {
  return pc.waitForTransactionReceipt({ hash });
}
function g$Transfers(receipt: TransactionReceipt) {
  const out: { from: Address; to: Address; value: bigint }[] = [];
  for (const l of receipt.logs) {
    if (!same(l.address, G_DOLLAR)) continue;
    try {
      const ev = decodeEventLog({ abi: erc20Abi, data: l.data, topics: l.topics });
      if (ev.eventName === "Transfer") out.push(ev.args);
    } catch {
      // not a Transfer (e.g. ERC-777 Sent)
    }
  }
  return out;
}
function gameEvents(receipt: TransactionReceipt) {
  return receipt.logs
    .filter((l) => same(l.address, PROXY))
    .flatMap((l) => {
      try {
        return [decodeEventLog({ abi: gameAbi, data: l.data, topics: l.topics })];
      } catch {
        return [];
      }
    });
}

// ─── State read through the proxy ───────────────────────────────────────────

async function playerState(a: Address) {
  const [xp, streakCount, lastPlayTimestamp, shieldCount, undoCredits, username, xpBoost, bestScore, bestTile, claimedMilestones, referrerOf, referralCount, session] =
    await Promise.all([
      pc.readContract({ ...game, functionName: "xp", args: [a] }),
      pc.readContract({ ...game, functionName: "streakCount", args: [a] }),
      pc.readContract({ ...game, functionName: "lastPlayTimestamp", args: [a] }),
      pc.readContract({ ...game, functionName: "shieldCount", args: [a] }),
      pc.readContract({ ...game, functionName: "undoCredits", args: [a] }),
      pc.readContract({ ...game, functionName: "usernames", args: [a] }),
      pc.readContract({ ...game, functionName: "getXpBoost", args: [a] }),
      pc.readContract({ ...game, functionName: "bestScore", args: [a] }),
      pc.readContract({ ...game, functionName: "bestTile", args: [a] }),
      pc.readContract({ ...game, functionName: "claimedMilestones", args: [a] }),
      pc.readContract({ ...game, functionName: "referrerOf", args: [a] }),
      pc.readContract({ ...game, functionName: "referralCount", args: [a] }),
      pc.readContract({ ...game, functionName: "getSession", args: [a] }),
    ]);
  const cosmeticsOwned = await Promise.all(COSMETIC_IDS.map((id) => pc.readContract({ ...game, functionName: "cosmeticsOwned", args: [a, id] })));
  // The player's own G$ at the fork's timestamp: unchanged unless G$ actually moved (streams don't affect it).
  const gDollarAtForkTime = await pc.readContract({ address: G_DOLLAR, abi: erc20Abi, functionName: "realtimeBalanceOf", args: [a, forkTime] });
  return { xp, streakCount, lastPlayTimestamp, shieldCount, undoCredits, username, xpBoost, bestScore, bestTile, claimedMilestones, referrerOf, referralCount, session, cosmeticsOwned, gDollarAtForkTime };
}
async function contractState() {
  const [gDollar, identity, shieldPrice, boost2xPrice, boost5xPrice, undoPrice, leaderboardSeeded, leaderboard] = await Promise.all([
    pc.readContract({ ...game, functionName: "gDollar" }),
    pc.readContract({ ...game, functionName: "identity" }),
    pc.readContract({ ...game, functionName: "shieldPrice" }),
    pc.readContract({ ...game, functionName: "boost2xPrice" }),
    pc.readContract({ ...game, functionName: "boost5xPrice" }),
    pc.readContract({ ...game, functionName: "undoPrice" }),
    pc.readContract({ ...game, functionName: "leaderboardSeeded" }),
    pc.readContract({ ...game, functionName: "getLeaderboard" }),
  ]);
  const cosmetics = await Promise.all(COSMETIC_IDS.map((id) => pc.readContract({ ...game, functionName: "getCosmeticItem", args: [id] })));
  const treasury = await balance(PROXY);
  return { gDollar, identity, prices: { shieldPrice, boost2xPrice, boost5xPrice, undoPrice }, cosmetics, leaderboardSeeded, leaderboard, treasury };
}

const before = { contract: await contractState(), players: await Promise.all(PLAYERS.map((p) => playerState(p.address))) };
console.log("Before step a (read through the proxy):");
PLAYERS.forEach((p, i) => {
  const s = before.players[i];
  console.log(`  ${p.name.padEnd(18)} xp ${s.xp}, streak ${s.streakCount}, shields ${s.shieldCount}, undo credits ${s.undoCredits}, username "${s.username}"`);
});
const bp = before.contract.prices;
console.log(`  prices: shield ${g$(bp.shieldPrice)}, 2x boost ${g$(bp.boost2xPrice)}, 5x boost ${g$(bp.boost5xPrice)}, undo ${g$(bp.undoPrice)}; treasury ${g$(before.contract.treasury)}\n`);

// ─── a. ownership → Safe ────────────────────────────────────────────────────

const ownerBefore = await pc.readContract({ ...game, functionName: "owner" });
check("a", "the proxy's owner is the expected wallet", same(ownerBefore, OWNER), ownerBefore);
const transferOwnershipCalldata = encodeFunctionData({ abi: gameAbi, functionName: "transferOwnership", args: [SAFE] });
const ownerWallet = await impersonateWithGas(OWNER, "owner");
const txA = await ownerWallet.writeContract({ ...game, functionName: "transferOwnership", args: [SAFE] });
const rcA = await receiptOf(txA);
const inputA = (await pc.getTransaction({ hash: txA })).input;
const evA = gameEvents(rcA).find((e) => e.eventName === "OwnershipTransferred");
check("a", "owner calls transferOwnership(Safe)", rcA.status === "success" && inputA === transferOwnershipCalldata, `gas ${rcA.gasUsed}, calldata ${transferOwnershipCalldata}`);
check(
  "a",
  "OwnershipTransferred(owner → Safe) emitted; owner() is the Safe",
  !!evA && evA.eventName === "OwnershipTransferred" && same(evA.args.previousOwner, OWNER) && same(evA.args.newOwner, SAFE) &&
    same(await pc.readContract({ ...game, functionName: "owner" }), SAFE),
);
let oldOwnerBlocked = false;
try {
  await pc.simulateContract({ ...game, functionName: "upgradeToAndCall", args: [liveImpl, "0x"], account: OWNER });
} catch (e) {
  oldOwnerBlocked = String(e).includes("OwnableUnauthorizedAccount");
}
check("a", "the previous owner can no longer upgrade (OwnableUnauthorizedAccount)", oldOwnerBlocked);

// ─── b. deploy the new implementation ───────────────────────────────────────

const constructorArgument = encodeAbiParameters([{ type: "address" }], [UBI_SCHEME]);
const { contract: impl, deploymentTransaction } = await viem.sendDeploymentTransaction("Game2048", [UBI_SCHEME]);
const rcB = await receiptOf(deploymentTransaction.hash);
const newImpl = getAddress(impl.address);
check("b", "new implementation deployed with ubiRecipient = UBIScheme", rcB.status === "success", `${newImpl}, gas ${rcB.gasUsed}, constructor argument ${constructorArgument}`);
const artifact = await hre.artifacts.readArtifact("Game2048");
const deployedCode = (await pc.getCode({ address: newImpl }))!;
const refs = Object.values(artifact.immutableReferences ?? {}).flat();
const immutableValues = new Set(refs.map(({ start, length }) => deployedCode.slice(2 + start * 2, 2 + (start + length) * 2)));
let zeroed = deployedCode.slice(2);
for (const { start, length } of refs) zeroed = zeroed.slice(0, start * 2) + "00".repeat(length) + zeroed.slice((start + length) * 2);
const pad = (a: Address) => a.slice(2).toLowerCase().padStart(64, "0");
check(
  "b",
  "deployed code is the compiled artifact; its immutables are ubiRecipient = UBIScheme and __self = itself",
  `0x${zeroed}` === artifact.deployedBytecode && immutableValues.size === 2 && immutableValues.has(pad(UBI_SCHEME)) && immutableValues.has(pad(newImpl)),
  `${(deployedCode.length - 2) / 2} bytes; creation keccak ${keccak256(artifact.bytecode as Hex)}, runtime keccak (immutables zeroed) ${keccak256(artifact.deployedBytecode as Hex)}`,
);
const implRead = { address: newImpl, abi: gameAbi } as const;
check(
  "b",
  "implementation: ubiRecipient() = UBIScheme, UBI_CONTRIBUTION_BPS = 500, proxiableUUID = the EIP-1967 slot",
  same(await pc.readContract({ ...implRead, functionName: "ubiRecipient" }), UBI_SCHEME) &&
    (await pc.readContract({ ...implRead, functionName: "UBI_CONTRIBUTION_BPS" })) === UBI_BPS &&
    (await pc.readContract({ ...implRead, functionName: "proxiableUUID" })) === IMPL_SLOT,
);
let implLocked = false;
try {
  await pc.simulateContract({ ...implRead, functionName: "initialize", args: [G_DOLLAR, G_DOLLAR] });
} catch (e) {
  implLocked = String(e).includes("InvalidInitialization");
}
check("b", "the implementation's initializers are disabled (InvalidInitialization)", implLocked);

// ─── c. the Safe upgrades the proxy ─────────────────────────────────────────

const upgradeCalldata = encodeFunctionData({ abi: gameAbi, functionName: "upgradeToAndCall", args: [newImpl, "0x"] });
const safeWallet = await impersonateWithGas(SAFE, "Safe");
const txC = await safeWallet.writeContract({ ...game, functionName: "upgradeToAndCall", args: [newImpl, "0x"] });
const rcC = await receiptOf(txC);
const inputC = (await pc.getTransaction({ hash: txC })).input;
const evC = gameEvents(rcC).find((e) => e.eventName === "Upgraded");
check("c", "the Safe calls upgradeToAndCall(newImpl, 0x)", rcC.status === "success" && inputC === upgradeCalldata, `gas ${rcC.gasUsed}`);
check(
  "c",
  "Upgraded(newImpl) emitted; the EIP-1967 slot holds newImpl",
  !!evC && evC.eventName === "Upgraded" && same(evC.args.implementation, newImpl) && same(await implAt(), newImpl),
);
check(
  "c",
  "through the proxy: ubiRecipient() = UBIScheme, UBI_CONTRIBUTION_BPS = 500, owner() still the Safe",
  same(await pc.readContract({ ...game, functionName: "ubiRecipient" }), UBI_SCHEME) &&
    (await pc.readContract({ ...game, functionName: "UBI_CONTRIBUTION_BPS" })) === UBI_BPS &&
    same(await pc.readContract({ ...game, functionName: "owner" }), SAFE),
);

// ─── d. nothing else changed ────────────────────────────────────────────────

const after = { contract: await contractState(), players: await Promise.all(PLAYERS.map((p) => playerState(p.address))) };
PLAYERS.forEach((p, i) => {
  const b = before.players[i], a = after.players[i];
  const changed = (Object.keys(b) as (keyof typeof b)[]).filter((k) => json(b[k]) !== json(a[k]));
  check(
    "d",
    `${p.name}: XP, streak, shields, undo credits, username and every other field unchanged`,
    changed.length === 0,
    changed.length ? `changed: ${changed.join(", ")}` : `xp ${a.xp}, streak ${a.streakCount}, shields ${a.shieldCount}, undo ${a.undoCredits}, "${a.username}"`,
  );
});
check("d", "shop prices unchanged (shield, 2x boost, 5x boost, undo)", json(after.contract.prices) === json(before.contract.prices), json(after.contract.prices));
check("d", "cosmetic catalog unchanged (ids 1-5)", json(after.contract.cosmetics) === json(before.contract.cosmetics));
check("d", "treasury balance unchanged", after.contract.treasury === before.contract.treasury, g$(after.contract.treasury));
check(
  "d",
  "gDollar, identity, leaderboard and leaderboardSeeded unchanged",
  json([after.contract.gDollar, after.contract.identity, after.contract.leaderboard, after.contract.leaderboardSeeded]) ===
    json([before.contract.gDollar, before.contract.identity, before.contract.leaderboard, before.contract.leaderboardSeeded]),
);

// ─── e. a real player buys one item of each type ────────────────────────────

const prices = after.contract.prices;
const owned = await Promise.all(COSMETIC_IDS.map((id) => pc.readContract({ ...game, functionName: "cosmeticsOwned", args: [BUYER, id] })));
const catalog = COSMETIC_IDS.map((id, i) => ({ id, ...after.contract.cosmetics[i], owned: owned[i] })).filter((c) => c.exists);
const cosmetic = [...catalog].sort((x, y) => (x.owned === y.owned ? (y.price > x.price ? 1 : -1) : x.owned ? 1 : -1))[0];
if (!cosmetic) throw new Error("no cosmetic item exists in the catalog");

type Purchase = { label: string; item: number; itemId: bigint; quantity: bigint; price: bigint; send: () => Promise<Hex>; delivered: () => Promise<boolean> };
const buyerWallet = await impersonateWithGas(BUYER, "buyer");
const boostOf = () => pc.readContract({ ...game, functionName: "getXpBoost", args: [BUYER] });
const shields0 = await pc.readContract({ ...game, functionName: "shieldCount", args: [BUYER] });
const undo0 = await pc.readContract({ ...game, functionName: "undoCredits", args: [BUYER] });
const purchases: Purchase[] = [
  {
    label: "streak shield", item: 0, itemId: 0n, quantity: 1n, price: prices.shieldPrice,
    send: () => buyerWallet.writeContract({ ...game, functionName: "buyStreakShield" }),
    delivered: async () => (await pc.readContract({ ...game, functionName: "shieldCount", args: [BUYER] })) === shields0 + 1n,
  },
  {
    label: "2x XP boost", item: 1, itemId: 2n, quantity: 1n, price: prices.boost2xPrice,
    send: () => buyerWallet.writeContract({ ...game, functionName: "buyXpBoost", args: [2] }),
    delivered: async () => (await boostOf()).multiplier === 2,
  },
  {
    label: "5x XP boost", item: 1, itemId: 5n, quantity: 1n, price: prices.boost5xPrice,
    send: () => buyerWallet.writeContract({ ...game, functionName: "buyXpBoost", args: [5] }),
    delivered: async () => (await boostOf()).multiplier === 5,
  },
  {
    label: "undo move", item: 2, itemId: 0n, quantity: 1n, price: prices.undoPrice,
    send: () => buyerWallet.writeContract({ ...game, functionName: "buyUndoMove", args: [1n] }),
    delivered: async () => (await pc.readContract({ ...game, functionName: "undoCredits", args: [BUYER] })) === undo0 + 1n,
  },
  {
    label: `cosmetic #${cosmetic.id}${cosmetic.owned ? " (already owned)" : ""}`, item: 3, itemId: cosmetic.id, quantity: 1n, price: cosmetic.price,
    send: () => buyerWallet.writeContract({ ...game, functionName: "buyCosmetic", args: [cosmetic.id] }),
    delivered: async () => pc.readContract({ ...game, functionName: "cosmeticsOwned", args: [BUYER, cosmetic.id] }),
  },
];
const total = purchases.reduce((s, p) => s + p.price, 0n);
const buyerG0 = await balance(BUYER);
check("e", "the buyer is a real player who can afford one of each item", buyerG0 >= total, `${BUYER} holds ${g$(buyerG0)}; one of each costs ${g$(total)}`);

// Balance deltas are exact only for accounts without a Superfluid stream (G$ is a SuperToken).
const [b0, t0] = [await balance(BUYER), await balance(PROXY)];
await networkHelpers.time.increase(600);
check("e", "the buyer's and the contract's G$ balances don't stream (so balance deltas are exact)", (await balance(BUYER)) === b0 && (await balance(PROXY)) === t0);

const rcApprove = await receiptOf(await buyerWallet.writeContract({ address: G_DOLLAR, abi: erc20Abi, functionName: "approve", args: [PROXY, total] }));
check("e", "the buyer approves the game for exactly the total", rcApprove.status === "success", g$(total));

const results: Record<string, unknown>[] = [];
let paidTotal = 0n, ubiTotal = 0n, keptTotal = 0n;
for (const p of purchases) {
  const contribution = (p.price * UBI_BPS) / 10_000n;
  const [buyer0, proxy0] = [await balance(BUYER), await balance(PROXY)];
  const rc = await receiptOf(await p.send());
  const [buyer1, proxy1] = [await balance(BUYER), await balance(PROXY)];
  const transfers = g$Transfers(rc);
  const fromBuyer = transfers.filter((t) => same(t.from, BUYER));
  const toUbi = transfers.filter((t) => same(t.to, UBI_SCHEME));
  const evs = gameEvents(rc).flatMap((e) => (e.eventName === "UbiContribution" ? [e.args] : []));
  const ev = evs[0];
  const tag = `${p.label} at ${g$(p.price)}`;
  check("e", `${tag}: purchase succeeds and the item is delivered`, rc.status === "success" && (await p.delivered()), `gas ${rc.gasUsed}`);
  check(
    "e",
    `${tag}: the buyer pays exactly the listed price`,
    buyer0 - buyer1 === p.price && fromBuyer.length === 1 && same(fromBuyer[0].to, PROXY) && fromBuyer[0].value === p.price,
    `buyer −${g$(buyer0 - buyer1)}`,
  );
  check(
    "e",
    `${tag}: 5% reaches the UBIScheme`,
    toUbi.length === 1 && same(toUbi[0].from, PROXY) && toUbi[0].value === contribution &&
      (await pc.readContract({ ...game, functionName: "ubiContributionFor", args: [p.price] })) === contribution,
    `Transfer contract → UBIScheme ${g$(toUbi[0]?.value ?? 0n)}`,
  );
  check("e", `${tag}: 95% stays in the contract`, proxy1 - proxy0 === p.price - contribution && transfers.length === 2, `contract +${g$(proxy1 - proxy0)}; ${transfers.length} G$ transfers in the tx`);
  check(
    "e",
    `${tag}: UbiContribution emitted with buyer, item, itemId, quantity, amount, contribution and recipient`,
    evs.length === 1 && !!ev && same(ev.buyer, BUYER) && ev.item === p.item && ev.itemId === p.itemId && ev.quantity === p.quantity &&
      ev.amountPaid === p.price && ev.contribution === contribution && same(ev.recipient, UBI_SCHEME),
  );
  paidTotal += buyer0 - buyer1;
  ubiTotal += toUbi[0]?.value ?? 0n;
  keptTotal += proxy1 - proxy0;
  results.push({ purchase: p.label, price: p.price, contribution, tx: rc.transactionHash, gas: rc.gasUsed, transfers, event: ev });
}
console.log(`\nPurchases: paid ${g$(paidTotal)}, to the UBIScheme ${g$(ubiTotal)}, kept by the contract ${g$(keptTotal)}`);

// ─── Report ─────────────────────────────────────────────────────────────────

const failed = checks.filter((c) => !c.pass);
console.log("\nRelease values:");
console.log(`  constructor argument: ubiRecipient = ${UBI_SCHEME}; ABI-encoded ${constructorArgument}`);
console.log(`  transferOwnership(Safe) calldata, to the proxy: ${transferOwnershipCalldata}`);
console.log(`  upgradeToAndCall(<newImpl>, 0x) calldata, to the proxy, from the Safe: 0x4f1ef286 + <newImpl, left-padded to 32 bytes> + ${"0".repeat(62)}40 + ${"0".repeat(64)}`);
console.log(`  (with this fork's implementation ${newImpl}: ${upgradeCalldata})`);
if (topUps.length) console.log(`  fork-only CELO gas top-ups: ${topUps.join("; ")}`);
if (process.env.REPORT) {
  writeFileSync(
    process.env.REPORT,
    json({
      forkBlock, forkTime, rpcHost: new URL(FORK_URL).host, liveImpl, newImpl, constructorArgument, transferOwnershipCalldata, upgradeCalldata,
      creationKeccak: keccak256(artifact.bytecode as Hex), runtimeKeccakImmutablesZeroed: keccak256(artifact.deployedBytecode as Hex),
      players: PLAYERS.map((p, i) => ({ ...p, before: before.players[i], after: after.players[i] })),
      contractBefore: before.contract, contractAfter: after.contract, purchases: results, topUps, checks,
    }) + "\n",
  );
}
console.log(`\n${failed.length === 0 ? "REHEARSAL PASSED" : "REHEARSAL FAILED"}: ${checks.length - failed.length} of ${checks.length} checks passed. Nothing was broadcast; the fork is discarded on exit.`);
if (failed.length) process.exitCode = 1;
