/**
 * Rehearse the Game2048 UBI-contribution go-live on a FORK of Celo mainnet, in the release order of
 * docs/runbooks/UBI_GO_LIVE_RUNBOOK.md:
 *
 *   a. the current owner sends transferOwnership(Safe), with the runbook's exact calldata;
 *   b. the new implementation is deployed with ubiRecipient = GoodDollar's UBIScheme (in node mode, with the
 *      runbook's exact `hardhat ignition deploy` command);
 *   c. the Safe executes upgradeToAndCall(newImpl, 0x) from the Transaction Builder file that
 *      scripts/release/make-safe-batch.ts writes: two of the Safe's real signers approve it and one executes
 *      Safe.execTransaction, as on mainnet;
 *   d. for 5 real players, XP, streaks, credits, usernames and every other per-player field read through the
 *      proxy are unchanged, and so are the shop prices and the treasury balance;
 *   e. a real player buys one item of each type: they pay exactly the listed price, 5% reaches the
 *      UBIScheme, 95% stays in the contract, and UbiContribution is emitted;
 *   f. the recipient is the address GoodDollar's own NameService names "UBISCHEME";
 *   g. both rollbacks work from their Transaction Builder files: back to V6 (purchases send nothing to UBI,
 *      player state kept), then ownership back to the previous owner wallet.
 *
 * Nothing is broadcast to mainnet. Owners, signers and the player are impersonated on the fork. The only
 * fork-only edits are CELO gas top-ups for impersonated accounts with too little CELO (reported).
 *
 * In-process fork (quick):
 *   CELO_FORK_URL=<archive rpc> npx hardhat run --build-profile production scripts/checks/rehearse-ubi-contribution.ts
 *
 * Node mode (full: also runs the runbook's deploy, Safe-file and check commands against the fork):
 *   CELO_FORK_URL=<archive rpc> npx hardhat --config hardhat.celo-fork.config.ts node --network celoFork --build-profile production   # terminal 1
 *   NODE_MODE=1 npx hardhat run --network localhost --build-profile production scripts/checks/rehearse-ubi-contribution.ts
 * (Not `hardhat node --fork …`: Hardhat 3.8.0 ignores --fork and --chain-id; see hardhat.celo-fork.config.ts.)
 * Node mode refuses to run unless the node reports chain id 42220 and holds the live proxy's code.
 *
 * Optional: FORK_BLOCK=<number> (in-process mode), REPORT=<path> (JSON report). Exits non-zero if any check fails.
 */
import hre, { network } from "hardhat";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import {
  CURRENT_OWNER as OWNER, G_DOLLAR, IMPL_SLOT, PROXY, SAFE, UBI_BPS, UBI_SCHEME, V6_IMPL,
  callFromBatch, checkImplementation, checkPurchase, constructorArgument, resolveUbiScheme, safeAbi, safeEvents,
  safeTxHash, transferOwnershipCalldata, txBuilderBatch, upgradeCalldata, type BatchFile,
} from "../release/ubiGoLive.js";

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

const NODE_MODE = !!process.env.NODE_MODE;
const NODE_URL = "http://127.0.0.1:8545";
const FORK_URL = process.env.CELO_FORK_URL;
if (!NODE_MODE && !FORK_URL) throw new Error("Set CELO_FORK_URL to an archive RPC (e.g. https://rpc.ankr.com/celo), or NODE_MODE=1 with --network localhost");
const forkBlock = NODE_MODE
  ? await createPublicClient({ transport: http(NODE_URL) }).getBlockNumber()
  : process.env.FORK_BLOCK
    ? BigInt(process.env.FORK_BLOCK)
    : await createPublicClient({ transport: http(FORK_URL!) }).getBlockNumber();
const { viem, networkHelpers } = NODE_MODE
  ? await network.create()
  : await network.create({ network: "hardhatOp", override: { chainId: 42220, forking: { url: FORK_URL!, blockNumber: Number(forkBlock) } } });
const pc = await viem.getPublicClient();
if ((await pc.getChainId()) !== 42220 || ((await pc.getCode({ address: PROXY })) ?? "0x").length <= 2) {
  throw new Error(`Not a fork of Celo mainnet: chain id ${await pc.getChainId()}, no code at the proxy ${PROXY}`);
}
const game = { address: PROXY, abi: gameAbi } as const;
const forkTime = (await pc.getBlock({ blockNumber: forkBlock })).timestamp;
const implAt = async () => getAddress(`0x${(await pc.getStorageAt({ address: PROXY, slot: IMPL_SLOT }))!.slice(26)}`);
const liveImpl = await implAt();
console.log(`Fork of Celo mainnet at block ${forkBlock} (${new Date(Number(forkTime) * 1000).toISOString()}), ${NODE_MODE ? `node ${NODE_URL}` : `RPC ${new URL(FORK_URL!).host}`}`);
console.log(`Live implementation ${liveImpl}\n`);

/** Node mode: run one of the runbook's commands against the fork node, exactly as written there. */
const runbookCommands: { command: string; ok: boolean }[] = [];
function runbook(step: string, args: string[], env: Record<string, string>, input?: string): string {
  const shown = `${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ")} npx ${args.join(" ")}`;
  let out = "";
  let ok = true;
  try {
    out = execFileSync("npx", args, { env: { ...process.env, ...env, NODE_MODE: "" }, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 600_000 });
  } catch (e) {
    ok = false;
    out = String((e as { stdout?: string }).stdout ?? "") + String((e as { stderr?: string }).stderr ?? e);
  }
  runbookCommands.push({ command: shown, ok });
  check(step, `runbook command passes: ${shown}`, ok, ok ? (out.match(/ALL \d+ CHECKS PASSED|Wrote [^\n]+|successfully deployed/)?.[0] ?? "") : out.slice(-600));
  return out;
}
const checkCmd = (step: string, env: Record<string, string>) =>
  NODE_MODE && runbook(step, ["hardhat", "run", "--build-profile", "production", "scripts/release/check-go-live.ts"], { RPC: NODE_URL, ...env });

const balance = (a: Address) => pc.readContract({ address: G_DOLLAR, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const topUps: string[] = [];
async function impersonateWithGas(who: Address, label: string) {
  await networkHelpers.impersonateAccount(who);
  const celo = await pc.getBalance({ address: who });
  // Purchases cost ~0.09 CELO of gas each at Celo's current gas price; give fork accounts enough for the run.
  if (celo < 2n * 10n ** 18n) {
    await networkHelpers.setBalance(who, 2n * 10n ** 18n);
    topUps.push(`${label} ${who}: had ${celo} wei CELO, set to 2 CELO for gas`);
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

checkCmd("0", { STEP: "preflight" });
const ownerBefore = await pc.readContract({ ...game, functionName: "owner" });
check("a", "the proxy's owner is the expected wallet", same(ownerBefore, OWNER), ownerBefore);
// Exactly the bytes the runbook gives the owner to send (MetaMask hex data).
const transferData = transferOwnershipCalldata(SAFE);
const ownerWallet = await impersonateWithGas(OWNER, "owner");
const txA = await ownerWallet.sendTransaction({ to: PROXY, data: transferData, value: 0n });
const rcA = await receiptOf(txA);
const evA = gameEvents(rcA).find((e) => e.eventName === "OwnershipTransferred");
check("a", "owner sends the runbook's transferOwnership(Safe) calldata to the proxy", rcA.status === "success", `gas ${rcA.gasUsed}, data ${transferData}`);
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
checkCmd("a", { STEP: "ownership", TX: txA });

// ─── b. deploy the new implementation ───────────────────────────────────────

const artifact = await hre.artifacts.readArtifact("Game2048");
let newImpl: Address;
let deployGas = 0n;
if (NODE_MODE) {
  // The runbook's command, against the fork node, appending to a copy of the mainnet deployment record
  // (ignition/deployments/chain-42220) so the real run's journal handling is rehearsed too.
  const id = `rehearsal-${Date.now()}`;
  const dir = join("ignition", "deployments", id);
  cpSync(join("ignition", "deployments", "chain-42220"), dir, { recursive: true });
  try {
    runbook("b", ["hardhat", "ignition", "deploy", "./ignition/modules/Game2048UbiContributionImpl.ts", "--network", "localhost", "--build-profile", "production", "--deployment-id", id], {}, "y\n");
    const addresses = JSON.parse(readFileSync(join(dir, "deployed_addresses.json"), "utf8")) as Record<string, string>;
    newImpl = getAddress(addresses["Game2048UbiContributionImpl#Game2048UbiContribution"]);
    const kept = Object.keys(addresses).filter((k) => !k.startsWith("Game2048UbiContributionImpl#"));
    check("b", "the deployment record keeps every earlier mainnet entry and adds only the new implementation", kept.length === 10 && Object.keys(addresses).length === 11, `${Object.keys(addresses).length} entries`);
    const journal = readFileSync(join(dir, "journal.jsonl"), "utf8");
    const sent = journal.split("\n").filter((l) => l.includes("Game2048UbiContributionImpl#Game2048UbiContribution") && l.includes("\"hash\""));
    const hash = sent.map((l) => JSON.parse(l)).map((j) => j.transaction?.hash ?? j.hash).find(Boolean) as Hex | undefined;
    if (hash) deployGas = (await receiptOf(hash)).gasUsed;
    checkCmd("b", { STEP: "deploy", IMPL: newImpl, ...(hash ? { TX: hash } : {}) });
  } finally {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
} else {
  const { contract: impl, deploymentTransaction } = await viem.sendDeploymentTransaction("Game2048", [UBI_SCHEME]);
  const rcB = await receiptOf(deploymentTransaction.hash);
  check("b", "new implementation deployed with ubiRecipient = UBIScheme", rcB.status === "success", `constructor argument ${constructorArgument}`);
  newImpl = getAddress(impl.address);
  deployGas = rcB.gasUsed;
}
console.log(`      new implementation ${newImpl}${deployGas ? `, deploy gas ${deployGas}` : ""}`);
for (const c of await checkImplementation(pc, newImpl, artifact)) check("b", c.name, c.pass, c.detail);

// ─── c. the Safe upgrades the proxy, from the Transaction Builder file ──────

/** Executes a Transaction Builder file through the Safe: threshold-many real signers approve, one executes. */
async function executeSafeBatch(step: string, batch: BatchFile) {
  const call = callFromBatch(batch);
  const [owners, threshold, nonce] = await Promise.all([
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getOwners" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getThreshold" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "nonce" }),
  ]);
  const hash = safeTxHash(call, nonce);
  const onChain = await pc.readContract({
    address: SAFE, abi: safeAbi, functionName: "getTransactionHash",
    args: [call.to, call.value, call.data, 0, 0n, 0n, 0n, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", nonce],
  });
  check(step, "the Safe transaction hash computed for the signers equals the Safe's own getTransactionHash", hash === onChain, `nonce ${nonce}, ${hash}`);
  // The signers with the most CELO, as on mainnet (the executor pays the gas).
  const withCelo = await Promise.all(owners.map(async (o) => ({ o, celo: await pc.getBalance({ address: o }) })));
  const chosen = withCelo.sort((x, y) => (y.celo > x.celo ? 1 : -1)).slice(0, Number(threshold)).map((x) => x.o);
  const [executor, ...approvers] = chosen;
  for (const a of approvers) {
    const w = await impersonateWithGas(a, `signer ${a.slice(0, 6)}`);
    await receiptOf(await w.writeContract({ address: SAFE, abi: safeAbi, functionName: "approveHash", args: [hash] }));
  }
  // Pre-approved signatures (v = 1): r = signer, s = 0; sorted by signer address, as the Safe requires.
  const signatures = (`0x${[...chosen].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1))
    .map((o) => o.slice(2).toLowerCase().padStart(64, "0") + "0".repeat(64) + "01").join("")}`) as Hex;
  const exec = await impersonateWithGas(executor, `executor ${executor.slice(0, 6)}`);
  const tx = await exec.writeContract({
    address: SAFE, abi: safeAbi, functionName: "execTransaction",
    args: [call.to, call.value, call.data, 0, 0n, 0n, 0n, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", signatures],
  });
  const rc = await receiptOf(tx);
  const evs = safeEvents(rc);
  check(
    step,
    `the Safe executes it: ${chosen.length} of ${owners.length} signers (${chosen.map((o) => o.slice(0, 6)).join(", ")}), ExecutionSuccess for that hash, nonce +1`,
    rc.status === "success" && evs.some((e) => e.eventName === "ExecutionSuccess" && e.args.txHash === hash) && !evs.some((e) => e.eventName === "ExecutionFailure") &&
      (await pc.readContract({ address: SAFE, abi: safeAbi, functionName: "nonce" })) === nonce + 1n,
    `gas ${rc.gasUsed}, executor ${executor}`,
  );
  return { tx, rc, call, hash };
}

/** The Transaction Builder file for an action: in node mode written by the runbook's command, else in-process. */
async function safeBatch(step: string, action: "upgrade" | "rollback-upgrade" | "rollback-ownership", impl?: Address): Promise<BatchFile> {
  const out = join(".rehearsal-safe");
  rmSync(out, { recursive: true, force: true });
  try {
    if (NODE_MODE) {
      runbook(step, ["hardhat", "run", "--build-profile", "production", "scripts/release/make-safe-batch.ts"], { ACTION: action, RPC: NODE_URL, OUT: out, ...(impl ? { IMPL: impl } : {}) });
    } else {
      const data = action === "upgrade" ? upgradeCalldata(impl!) : action === "rollback-upgrade" ? upgradeCalldata(V6_IMPL) : transferOwnershipCalldata(OWNER);
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "batch.json"), JSON.stringify(txBuilderBatch({ to: PROXY, value: 0n, data, name: action, description: action })));
    }
    const files = readdirSync(out).filter((f) => f.endsWith(".json"));
    return JSON.parse(readFileSync(join(out, files[0]), "utf8")) as BatchFile;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const upgradeBatch = await safeBatch("c", "upgrade", newImpl);
const upgradeData = upgradeCalldata(newImpl);
check("c", "the Transaction Builder file holds exactly upgradeToAndCall(newImpl, 0x) to the proxy, value 0, valid checksum", (() => {
  const c = callFromBatch(upgradeBatch);
  return same(c.to, PROXY) && c.value === 0n && c.data === upgradeData;
})(), upgradeData);
const { tx: txC, rc: rcC } = await executeSafeBatch("c", upgradeBatch);
const evC = gameEvents(rcC).find((e) => e.eventName === "Upgraded");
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
checkCmd("c", { STEP: "upgrade", IMPL: newImpl, TX: txC });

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
  for (const c of await checkPurchase(pc, rc)) check("e", `${tag} (runbook purchase check): ${c.name}`, c.pass, c.detail);
  paidTotal += buyer0 - buyer1;
  ubiTotal += toUbi[0]?.value ?? 0n;
  keptTotal += proxy1 - proxy0;
  results.push({ purchase: p.label, price: p.price, contribution, tx: rc.transactionHash, gas: rc.gasUsed, transfers, event: ev });
}
console.log(`\nPurchases: paid ${g$(paidTotal)}, to the UBIScheme ${g$(ubiTotal)}, kept by the contract ${g$(keptTotal)}`);
check("e", "in total, exactly 5% of what was paid reached the UBIScheme", ubiTotal * 10_000n === paidTotal * UBI_BPS && paidTotal - ubiTotal === keptTotal, `${g$(ubiTotal)} of ${g$(paidTotal)}`);
checkCmd("e", { STEP: "purchase", TX: results[0].tx as string });

// ─── f. the recipient is GoodDollar's UBIScheme ─────────────────────────────

const registry = await resolveUbiScheme(pc);
check(
  "f",
  "ubiRecipient() is the address GoodDollar's NameService names \"UBISCHEME\" (game.identity() → nameService() → getAddress)",
  same(registry.ubiScheme, UBI_SCHEME) && same(await pc.readContract({ ...game, functionName: "ubiRecipient" }), registry.ubiScheme),
  `identity ${registry.identity} → nameService ${registry.nameService} → ${registry.ubiScheme}`,
);
check("f", "the UBIScheme is a contract", ((await pc.getCode({ address: UBI_SCHEME })) ?? "0x").length > 2);

// ─── g. rollback: back to V6, then ownership back ───────────────────────────

const beforeRollback = await Promise.all(PLAYERS.map((p) => playerState(p.address)));
const { tx: txG1 } = await executeSafeBatch("g", await safeBatch("g", "rollback-upgrade"));
check("g", "rollback: the proxy runs V6 again", same(await implAt(), V6_IMPL), await implAt());
const afterRollback = await Promise.all(PLAYERS.map((p) => playerState(p.address)));
check("g", "rollback: every field of the 5 players is unchanged by the rollback", json(afterRollback) === json(beforeRollback));
let ubiGone = false;
try { await pc.readContract({ ...game, functionName: "ubiRecipient" }); } catch { ubiGone = true; }
check("g", "rollback: ubiRecipient() is gone from the proxy", ubiGone);
await receiptOf(await buyerWallet.writeContract({ address: G_DOLLAR, abi: erc20Abi, functionName: "approve", args: [PROXY, prices.shieldPrice] }));
const [b2, t2] = [await balance(BUYER), await balance(PROXY)];
const rcG = await receiptOf(await buyerWallet.writeContract({ ...game, functionName: "buyStreakShield" }));
const transfersG = g$Transfers(rcG);
check(
  "g",
  "rollback: a purchase works as before the upgrade (full price to the contract, nothing to the UBIScheme, no UbiContribution)",
  rcG.status === "success" && b2 - (await balance(BUYER)) === prices.shieldPrice && (await balance(PROXY)) - t2 === prices.shieldPrice &&
    transfersG.length === 1 && same(transfersG[0].to, PROXY) && !gameEvents(rcG).some((e) => e.eventName === "UbiContribution"),
  `buyer −${g$(prices.shieldPrice)}, contract +${g$((await balance(PROXY)) - t2)}`,
);
checkCmd("g", { STEP: "rollback-upgrade", TX: txG1 });
const { tx: txG2 } = await executeSafeBatch("g", await safeBatch("g", "rollback-ownership"));
check("g", "rollback: owner() is the previous owner wallet again", same(await pc.readContract({ ...game, functionName: "owner" }), OWNER));
checkCmd("g", { STEP: "rollback-ownership", TX: txG2 });

// ─── Report ─────────────────────────────────────────────────────────────────

const failed = checks.filter((c) => !c.pass);
console.log("\nRelease values:");
console.log(`  constructor argument: ubiRecipient = ${UBI_SCHEME}; ABI-encoded ${constructorArgument}`);
console.log(`  transferOwnership(Safe) calldata, to the proxy: ${transferData}`);
console.log(`  upgradeToAndCall(<newImpl>, 0x) calldata, to the proxy, from the Safe: 0x4f1ef286 + <newImpl, left-padded to 32 bytes> + ${"0".repeat(62)}40 + ${"0".repeat(64)}`);
console.log(`  (with this fork's implementation ${newImpl}: ${upgradeData})`);
if (runbookCommands.length) console.log(`  runbook commands run against the fork: ${runbookCommands.length}, ${runbookCommands.filter((c) => c.ok).length} passed`);
if (topUps.length) console.log(`  fork-only CELO gas top-ups: ${topUps.join("; ")}`);
if (process.env.REPORT) {
  writeFileSync(
    process.env.REPORT,
    json({
      forkBlock, forkTime, mode: NODE_MODE ? "node" : "in-process", liveImpl, newImpl, constructorArgument, transferData, upgradeData, runbookCommands,
      creationKeccak: keccak256(artifact.bytecode as Hex), runtimeKeccakImmutablesZeroed: keccak256(artifact.deployedBytecode as Hex),
      players: PLAYERS.map((p, i) => ({ ...p, before: before.players[i], after: after.players[i] })),
      contractBefore: before.contract, contractAfter: after.contract, purchases: results, topUps, checks,
    }) + "\n",
  );
}
console.log(`\n${failed.length === 0 ? "REHEARSAL PASSED" : "REHEARSAL FAILED"}: ${checks.length - failed.length} of ${checks.length} checks passed. Nothing was broadcast to mainnet.`);
if (failed.length) process.exitCode = 1;
