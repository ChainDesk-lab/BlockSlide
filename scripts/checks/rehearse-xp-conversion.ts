/**
 * Rehearse the XP to G$ conversion go-live on a FORK of Celo mainnet, in the order of
 * docs/runbooks/XP_CONVERSION_GO_LIVE_RUNBOOK.md:
 *
 *   a. the new implementation is deployed (in node mode, with the runbook's exact `hardhat ignition deploy`);
 *   b. the Safe executes upgradeToAndCall(newImpl, 0x) from the Transaction Builder file that
 *      scripts/release/make-xp-conversion-safe-batch.ts writes: two of the Safe's real signers approve, one executes;
 *   c. 5 real players' fields, prices, cosmetics, the leaderboard and the treasury are unchanged; conversion is off;
 *   d. consumeUndo: a real player's credits can't be spent by anyone else, and the player can still spend them;
 *   e. the Safe sets the approved parameters from its Transaction Builder file;
 *   f. real verified players play: spendable XP is credited, before any boost; lifetime XP as before;
 *   g. they convert: the week opens and reserves exactly one pool; the cap, the minimum and verification hold;
 *      the Safe can't withdraw reserved G$;
 *   h. the week ends (Monday 00:00 UTC): it closes, each converter claims XP × min(pool / XP, ceiling), and the
 *      rest of the pool returns to the free treasury;
 *   i. the emergency stop (cap 0) from its file blocks conversions;
 *   j. the rollback to UBI v3 from its file: player state kept, a purchase still sends 5% to UBI; upgrading
 *      again brings back every spendable balance.
 *
 * Nothing is broadcast to mainnet. Signers and players are impersonated on the fork; the only fork-only edits
 * are CELO gas top-ups for impersonated accounts (reported).
 *
 * In-process fork (quick):
 *   CELO_FORK_URL=<archive rpc> npx hardhat run --build-profile production scripts/checks/rehearse-xp-conversion.ts
 *
 * Node mode (full: also runs the runbook's deploy, Safe-file and check commands against the fork):
 *   CELO_FORK_URL=<archive rpc> npx hardhat --config hardhat.celo-fork.config.ts node --network celoFork --build-profile production   # terminal 1
 *   NODE_MODE=1 npx hardhat run --network localhost --build-profile production scripts/checks/rehearse-xp-conversion.ts
 *
 * Optional: FORK_BLOCK=<number> (in-process mode), REPORT=<path> (JSON report). Exits non-zero if any check fails.
 */
import hre, { network } from "hardhat";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, getAddress, http, keccak256, parseAbi, toHex, type Address, type Hex, type TransactionReceipt } from "viem";
import {
  APPROVED, G_DOLLAR, IMPL_SLOT, PREVIOUS_IMPL, PROXY, SAFE, UBI_SCHEME, callFromBatch, checkXpImplementation, g$, gTransfers,
  safeAbi, safeEvents, safeTxHash, setParamsCalldata, txBuilderBatch, upgradeCalldata, xpEvents, xpGameAbi, type BatchFile,
} from "../release/xpConversionGoLive.js";

const gameAbi = parseAbi([
  "function owner() view returns (address)",
  "function upgradeToAndCall(address newImplementation, bytes data) payable",
  "function gDollar() view returns (address)",
  "function identity() view returns (address)",
  "function ubiRecipient() view returns (address)",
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
  "function startSession(bytes32 seedHash)",
  "function submitScore(uint256 score, uint32 highestTile, uint256 moveCount, bytes32 seed, uint256 comboMoves)",
  "function buyXpBoost(uint8 multiplier)",
  "function buyStreakShield()",
  "event UbiContribution(address indexed buyer, uint8 indexed item, uint256 itemId, uint256 quantity, uint256 amountPaid, uint256 contribution, address indexed recipient)",
]);
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function approve(address, uint256) returns (bool)"]);
const identityAbi = parseAbi(["function isWhitelisted(address) view returns (bool)", "function getWhitelistedRoot(address) view returns (address)"]);

// Real players (names as on the leaderboard). The converters must be GoodDollar-verified at the fork block.
const PLAYERS: { name: string; address: Address }[] = [
  { name: "1234", address: "0x00C8279d4B7289b386b60B516151aD54c0cb26C7" },
  { name: "Boloooo", address: "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247" },
  { name: "Champee_01", address: "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4" },
  { name: "xthehacker", address: "0xF0CEe28C693E945129FdB2c32C90Ac567aA4F781" },
  { name: "Soso", address: "0xcb6f72152DB12546b21ef0dD5F614Ca532531838" }, // undo credits; a team wallet, not a converter
];
const UNVERIFIED: Address = "0x692B73866cc6073386e515003515aD6C1D37fb6c"; // TEN10
const COSMETIC_IDS = [1n, 2n, 3n, 4n, 5n];

type Check = { step: string; name: string; pass: boolean; detail: string };
const checks: Check[] = [];
function check(step: string, name: string, pass: boolean, detail = ""): boolean {
  checks.push({ step, name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  [${step}] ${name}${detail ? ` (${detail})` : ""}`);
  return pass;
}
const json = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
const same = (a: string, b: string) => getAddress(a) === getAddress(b);

// ─── Fork ───────────────────────────────────────────────────────────────────

const NODE_MODE = !!process.env.NODE_MODE;
const NODE_URL = "http://127.0.0.1:8545";
const FORK_URL = process.env.CELO_FORK_URL;
if (!NODE_MODE && !FORK_URL) throw new Error("Set CELO_FORK_URL to an archive RPC (e.g. https://rpc.ankr.com/celo), or NODE_MODE=1 with --network localhost");
const forkBlock = NODE_MODE
  ? await createPublicClient({ transport: http(NODE_URL) }).getBlockNumber()
  : process.env.FORK_BLOCK ? BigInt(process.env.FORK_BLOCK) : await createPublicClient({ transport: http(FORK_URL!) }).getBlockNumber();
const { viem, networkHelpers } = NODE_MODE
  ? await network.create()
  : await network.create({ network: "hardhatOp", override: { chainId: 42220, forking: { url: FORK_URL!, blockNumber: Number(forkBlock) } } });
const pc = await viem.getPublicClient();
if ((await pc.getChainId()) !== 42220 || ((await pc.getCode({ address: PROXY })) ?? "0x").length <= 2) {
  throw new Error(`Not a fork of Celo mainnet: chain id ${await pc.getChainId()}, no code at the proxy ${PROXY}`);
}
const artifact = await hre.artifacts.readArtifact("Game2048");
const game = { address: PROXY, abi: gameAbi } as const;
// The full ABI of the new build, so reverts decode to their custom error names.
const xg = { address: PROXY, abi: artifact.abi } as const;
const forkTime = (await pc.getBlock({ blockNumber: forkBlock })).timestamp;
const implAt = async () => getAddress(`0x${(await pc.getStorageAt({ address: PROXY, slot: IMPL_SLOT }))!.slice(26)}`);
console.log(`Fork of Celo mainnet at block ${forkBlock} (${new Date(Number(forkTime) * 1000).toISOString()}), ${NODE_MODE ? `node ${NODE_URL}` : `RPC ${new URL(FORK_URL!).host}`}`);
console.log(`Live implementation ${await implAt()}\n`);
check("0", "the proxy runs the UBI v3 implementation and the Safe owns it", same(await implAt(), PREVIOUS_IMPL) && same(await pc.readContract({ ...game, functionName: "owner" }), SAFE));

const runbookCommands: { command: string; ok: boolean }[] = [];
function runbook(step: string, args: string[], env: Record<string, string>, input?: string): string {
  const shown = `${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ")} npx ${args.join(" ")}`;
  let out = "", ok = true;
  try {
    out = execFileSync("npx", args, { env: { ...process.env, ...env, NODE_MODE: "" }, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 600_000 });
  } catch (e) {
    ok = false;
    out = String((e as { stdout?: string }).stdout ?? "") + String((e as { stderr?: string }).stderr ?? e);
  }
  runbookCommands.push({ command: shown, ok });
  check(step, `runbook command passes: ${shown}`, ok, ok ? (out.match(/ALL \d+ CHECKS PASSED|Wrote [^\n]+|successfully deployed/)?.[0] ?? "") : out.slice(-800));
  return out;
}
/**
 * While a runbook command runs (seconds to minutes), the node closes this process's idle keep-alive connection,
 * and the next request on it fails once ("Failed to make POST request"). Probe until a fresh connection answers.
 */
async function reconnect() {
  for (let i = 0; i < 5; i++) {
    try { await pc.getBlockNumber(); return; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
}
async function checkCmd(step: string, env: Record<string, string>) {
  if (!NODE_MODE) return;
  runbook(step, ["hardhat", "run", "--build-profile", "production", "scripts/release/check-xp-conversion.ts"], { RPC: NODE_URL, ...env });
  await reconnect();
}

const topUps: string[] = [];
async function impersonate(who: Address, label: string) {
  await networkHelpers.impersonateAccount(who);
  const celo = await pc.getBalance({ address: who });
  if (celo < 2n * 10n ** 18n) {
    await networkHelpers.setBalance(who, 2n * 10n ** 18n);
    const line = `${label} ${who.slice(0, 8)}…`;
    if (!topUps.some((t) => t.includes(`${who.slice(0, 8)}…`))) topUps.push(`${line}: had ${celo} wei CELO, set to 2 CELO for gas`);
  }
  return viem.getWalletClient(who);
}
const receiptOf = (hash: Hex): Promise<TransactionReceipt> => pc.waitForTransactionReceipt({ hash });
async function reverts(p: Promise<unknown>, name: string): Promise<boolean> {
  try { await p; return false; } catch (e) { return String(e).includes(name); }
}
const read = <T>(functionName: string, args: unknown[] = []) => pc.readContract({ ...xg, functionName, args } as never) as Promise<T>;

// ─── State read through the proxy ───────────────────────────────────────────

async function playerState(a: Address) {
  const f = ["xp", "streakCount", "lastPlayTimestamp", "shieldCount", "undoCredits", "usernames", "getXpBoost", "bestScore", "bestTile", "claimedMilestones", "referrerOf", "referralCount", "getSession"] as const;
  const values = await Promise.all(f.map((fn) => pc.readContract({ ...game, functionName: fn, args: [a] } as never)));
  const cosmetics = await Promise.all(COSMETIC_IDS.map((id) => pc.readContract({ ...game, functionName: "cosmeticsOwned", args: [a, id] })));
  return Object.fromEntries([...f.map((k, i) => [k, values[i]]), ["cosmetics", cosmetics]]);
}
/** One player at a time: a burst of ~70 parallel calls can drop connections to a local node. */
async function allPlayers() {
  const out: Awaited<ReturnType<typeof playerState>>[] = [];
  for (const p of PLAYERS) out.push(await playerState(p.address));
  return out;
}
async function contractState() {
  const fns = ["gDollar", "identity", "ubiRecipient", "shieldPrice", "boost2xPrice", "boost5xPrice", "undoPrice", "leaderboardSeeded", "getLeaderboard", "owner"] as const;
  const values = await Promise.all(fns.map((fn) => pc.readContract({ ...game, functionName: fn } as never)));
  const cosmetics = await Promise.all(COSMETIC_IDS.map((id) => pc.readContract({ ...game, functionName: "getCosmeticItem", args: [id] })));
  const treasury = await pc.readContract({ address: G_DOLLAR, abi: erc20, functionName: "balanceOf", args: [PROXY] });
  return { ...Object.fromEntries(fns.map((k, i) => [k, values[i]])), cosmetics, treasury };
}
const before = { contract: await contractState(), players: await allPlayers() };
await checkCmd("0", { STEP: "preflight" });

// ─── Safe execution from Transaction Builder files ──────────────────────────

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
  const withCelo = await Promise.all(owners.map(async (o) => ({ o, celo: await pc.getBalance({ address: o }) })));
  const chosen = withCelo.sort((x, y) => (y.celo > x.celo ? 1 : -1)).slice(0, Number(threshold)).map((x) => x.o);
  const [executor, ...approvers] = chosen;
  for (const a of approvers) {
    const w = await impersonate(a, `signer ${a.slice(0, 6)}`);
    await receiptOf(await w.writeContract({ address: SAFE, abi: safeAbi, functionName: "approveHash", args: [hash] }));
  }
  const signatures = (`0x${[...chosen].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1))
    .map((o) => o.slice(2).toLowerCase().padStart(64, "0") + "0".repeat(64) + "01").join("")}`) as Hex;
  const exec = await impersonate(executor, `executor ${executor.slice(0, 6)}`);
  const tx = await exec.writeContract({
    address: SAFE, abi: safeAbi, functionName: "execTransaction",
    args: [call.to, call.value, call.data, 0, 0n, 0n, 0n, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", signatures],
  });
  const rc = await receiptOf(tx);
  const evs = safeEvents(rc);
  check(step, `the Safe executes it: ${chosen.length} of ${owners.length} signers, ExecutionSuccess for that hash, nonce +1`,
    rc.status === "success" && evs.some((e) => e.eventName === "ExecutionSuccess" && e.args.txHash === hash) && !evs.some((e) => e.eventName === "ExecutionFailure") &&
      (await pc.readContract({ address: SAFE, abi: safeAbi, functionName: "nonce" })) === nonce + 1n,
    `gas ${rc.gasUsed}, executor ${executor.slice(0, 8)}…`);
  return { tx, rc };
}

type Action = "upgrade" | "set-params" | "stop" | "rollback-upgrade";
async function safeBatch(step: string, action: Action, impl?: Address): Promise<BatchFile> {
  const out = ".rehearsal-safe-xp";
  rmSync(out, { recursive: true, force: true });
  try {
    if (NODE_MODE) {
      runbook(step, ["hardhat", "run", "--build-profile", "production", "scripts/release/make-xp-conversion-safe-batch.ts"], { ACTION: action, RPC: NODE_URL, OUT: out, ...(impl ? { IMPL: impl } : {}) });
      await reconnect();
    } else {
      const s = action === "stop" ? { ...APPROVED, weeklyCapXp: 0n } : APPROVED;
      const data = action === "upgrade" ? upgradeCalldata(impl!) : action === "rollback-upgrade" ? upgradeCalldata(PREVIOUS_IMPL) : setParamsCalldata(s);
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "batch.json"), JSON.stringify(txBuilderBatch({ to: PROXY, value: 0n, data, name: action, description: action })));
    }
    const files = readdirSync(out).filter((f) => f.endsWith(".json"));
    return JSON.parse(readFileSync(join(out, files[0]), "utf8")) as BatchFile;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// ─── a. deploy ──────────────────────────────────────────────────────────────

let newImpl: Address;
let deployGas = 0n;
if (NODE_MODE) {
  const id = `rehearsal-xp-${Date.now()}`;
  const dir = join("ignition", "deployments", id);
  cpSync(join("ignition", "deployments", "chain-42220"), dir, { recursive: true });
  try {
    runbook("a", ["hardhat", "ignition", "deploy", "./ignition/modules/Game2048XpConversionImpl.ts", "--network", "localhost", "--build-profile", "production", "--deployment-id", id], {}, "y\n");
    await reconnect();
    const addresses = JSON.parse(readFileSync(join(dir, "deployed_addresses.json"), "utf8")) as Record<string, string>;
    newImpl = getAddress(addresses["Game2048XpConversionImpl#Game2048XpConversion"]);
    const before10 = Object.keys(JSON.parse(readFileSync(join("ignition", "deployments", "chain-42220", "deployed_addresses.json"), "utf8"))).length;
    check("a", "the deployment record keeps every earlier mainnet entry and adds only the new implementation", Object.keys(addresses).length === before10 + 1, `${Object.keys(addresses).length} entries`);
    const journal = readFileSync(join(dir, "journal.jsonl"), "utf8");
    const hash = journal.split("\n").filter((l) => l.includes("Game2048XpConversionImpl#Game2048XpConversion") && l.includes("\"hash\""))
      .map((l) => JSON.parse(l)).map((j) => j.transaction?.hash ?? j.hash).find(Boolean) as Hex | undefined;
    if (hash) deployGas = (await receiptOf(hash)).gasUsed;
    await checkCmd("a", { STEP: "deploy", IMPL: newImpl, ...(hash ? { TX: hash } : {}) });
  } finally {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
} else {
  const { contract: impl, deploymentTransaction } = await viem.sendDeploymentTransaction("Game2048", [UBI_SCHEME]);
  const rc = await receiptOf(deploymentTransaction.hash);
  check("a", "new implementation deployed with ubiRecipient = UBIScheme", rc.status === "success");
  newImpl = getAddress(impl.address);
  deployGas = rc.gasUsed;
}
console.log(`      new implementation ${newImpl}, deploy gas ${deployGas}`);
for (const c of await checkXpImplementation(pc, newImpl, artifact)) check("a", c.name, c.pass, c.detail);

// ─── b. the Safe upgrades the proxy ─────────────────────────────────────────

const upgradeBatch = await safeBatch("b", "upgrade", newImpl);
check("b", "the Transaction Builder file holds exactly upgradeToAndCall(newImpl, 0x) to the proxy, value 0, valid checksum", (() => {
  const c = callFromBatch(upgradeBatch);
  return same(c.to, PROXY) && c.value === 0n && c.data === upgradeCalldata(newImpl);
})());
const { tx: txUp, rc: rcUp } = await executeSafeBatch("b", upgradeBatch);
const up = xpEvents(rcUp).find((e) => e.eventName === "Upgraded");
check("b", "Upgraded(newImpl) emitted; the EIP-1967 slot holds newImpl", !!up && up.eventName === "Upgraded" && same(up.args.implementation, newImpl) && same(await implAt(), newImpl), `gas ${rcUp.gasUsed}`);
await checkCmd("b", { STEP: "upgrade", IMPL: newImpl, TX: txUp });

// ─── c. nothing else changed; conversion is off ─────────────────────────────

const after = { contract: await contractState(), players: await allPlayers() };
PLAYERS.forEach((p, i) => {
  const changed = Object.keys(before.players[i]).filter((k) => json(before.players[i][k]) !== json(after.players[i][k]));
  check("c", `${p.name}: XP, streak, shields, undo credits, username and every other field unchanged`, changed.length === 0, changed.length ? `changed: ${changed.join(", ")}` : `xp ${after.players[i].xp}`);
});
check("c", "prices, cosmetics, leaderboard, gDollar, identity, ubiRecipient, owner and treasury unchanged", json(after.contract) === json(before.contract), g$(after.contract.treasury as bigint));
const spendable0 = await Promise.all(PLAYERS.map((p) => read<bigint>("spendableXp", [p.address])));
check("c", "spendable XP is 0 for every player at the upgrade", spendable0.every((x) => x === 0n));
check("c", "conversion is off: settings and reserved all 0", json(await Promise.all(["weeklyPool", "maxRatePerXp", "minConversionXp", "weeklyCapXp", "conversionReserved"].map((f) => read<bigint>(f)))) === json(["0", "0", "0", "0", "0"]));

// ─── d. consumeUndo ─────────────────────────────────────────────────────────

const soso = PLAYERS[4].address;
const credits = await read<bigint>("undoCredits", [soso]);
await impersonate(PLAYERS[0].address, "1234");
check("d", "someone else can't spend Soso's undo credits (NotPlayer)",
  await reverts(pc.simulateContract({ ...xg, functionName: "consumeUndo", args: [soso], account: PLAYERS[0].address }), "NotPlayer"), `Soso holds ${credits}`);
if (credits > 0n) {
  const w = await impersonate(soso, "Soso");
  await receiptOf(await w.writeContract({ ...xg, functionName: "consumeUndo", args: [soso] }));
  check("d", "Soso can spend one of Soso's own credits", (await read<bigint>("undoCredits", [soso])) === credits - 1n);
}

// ─── e. the Safe sets the approved parameters ──────────────────────────────

const { tx: txParams } = await executeSafeBatch("e", await safeBatch("e", "set-params"));
check("e", "the parameters are the approved values", json(await Promise.all(["weeklyPool", "maxRatePerXp", "minConversionXp", "weeklyCapXp"].map((f) => read<bigint>(f)))) ===
  json([APPROVED.weeklyPool, APPROVED.maxRatePerXp, APPROVED.minConversionXp, APPROVED.weeklyCapXp]));
await checkCmd("e", { STEP: "params", TX: txParams });

// ─── f. real players play ───────────────────────────────────────────────────

const identity = await pc.readContract({ ...game, functionName: "identity" });
const verified = await Promise.all(PLAYERS.slice(0, 4).map((p) => pc.readContract({ address: identity, abi: identityAbi, functionName: "isWhitelisted", args: [p.address] })));
const converters = PLAYERS.slice(0, 4).filter((_, i) => verified[i]);
check("f", "at least 3 of the chosen real players are GoodDollar-verified at the fork block", converters.length >= 3, converters.map((p) => p.name).join(", "));
let clock = Number(forkTime) + 600;
async function play(p: Address, label: string, score: bigint, combo: bigint) {
  const w = await impersonate(p, label);
  const seed = keccak256(toHex(`xp-rehearsal-${label}-${clock}`));
  await networkHelpers.time.setNextBlockTimestamp(clock += 60);
  await receiptOf(await w.writeContract({ ...game, functionName: "startSession", args: [keccak256(seed)] }));
  await networkHelpers.time.setNextBlockTimestamp(clock += 300);
  return receiptOf(await w.writeContract({ ...game, functionName: "submitScore", args: [score, 128, 400n, seed, combo] }));
}
const [p1, p2, p3] = converters;
// p1: 30,000 XP; p2: 60,000 XP (combo ×5); p3 buys a 5x boost first: 8,000 spendable, 40,000 lifetime.
for (const [p, score, combo] of [[p1, 300_000n, 0n], [p2, 120_000n, 5n]] as const) {
  const xp0 = await read<bigint>("xp", [p.address]);
  await play(p.address, p.name, score, combo);
  const want = (score / 10n) * (combo >= 5n ? 5n : 1n);
  const boost = await pc.readContract({ ...game, functionName: "getXpBoost", args: [p.address] });
  const mult = boost.expiry > BigInt(clock) ? BigInt(boost.multiplier) : 1n;
  check("f", `${p.name} plays: spendable XP +${want}, lifetime XP +${want * mult}${mult > 1n ? ` (active ${mult}x boost)` : ""}`,
    (await read<bigint>("spendableXp", [p.address])) === want && (await read<bigint>("xp", [p.address])) - xp0 === want * mult);
}
{
  const w = await impersonate(p3.address, p3.name);
  const price = await pc.readContract({ ...game, functionName: "boost5xPrice" });
  const has = await pc.readContract({ address: G_DOLLAR, abi: erc20, functionName: "balanceOf", args: [p3.address] });
  let bought = false;
  if (has >= price) {
    await receiptOf(await w.writeContract({ address: G_DOLLAR, abi: erc20, functionName: "approve", args: [PROXY, price] }));
    await networkHelpers.time.setNextBlockTimestamp(clock += 60);
    bought = (await receiptOf(await w.writeContract({ ...game, functionName: "buyXpBoost", args: [5] }))).status === "success";
  }
  const boost = await pc.readContract({ ...game, functionName: "getXpBoost", args: [p3.address] });
  const xp0 = await read<bigint>("xp", [p3.address]);
  const rc = await play(p3.address, p3.name, 80_000n, 0n);
  const mult = boost.expiry > BigInt(clock) ? BigInt(boost.multiplier) : 1n;
  const credited = xpEvents(rc).find((e) => e.eventName === "SpendableXpCredited");
  check("f", `${p3.name}${bought ? " buys a 5x boost (real G$) and" : ""} plays: spendable XP +8,000 (before the boost), lifetime +${8_000n * mult}`,
    mult > 1n && (await read<bigint>("spendableXp", [p3.address])) === 8_000n && (await read<bigint>("xp", [p3.address])) - xp0 === 8_000n * mult &&
      credited?.eventName === "SpendableXpCredited" && credited.args.amount === 8_000n,
    bought ? `boost ${mult}x` : `no boost bought (${g$(has)} < ${g$(price)}); active multiplier ${mult}`);
}

// ─── g. conversions ─────────────────────────────────────────────────────────

const week = await read<bigint>("currentWeek");
const free0 = await read<bigint>("freeTreasury");
async function convert(p: Address, label: string, amount: bigint) {
  const w = await impersonate(p, label);
  await networkHelpers.time.setNextBlockTimestamp(clock += 60);
  return receiptOf(await w.writeContract({ ...xg, functionName: "convertXp", args: [amount] }));
}
const rcC1 = await convert(p1.address, p1.name, 30_000n);
check("g", `${p1.name} converts 30,000 XP: the week opens and reserves exactly one pool`,
  rcC1.status === "success" && (await read<bigint>("conversionReserved")) === APPROVED.weeklyPool && (await read<bigint>("freeTreasury")) === free0 - APPROVED.weeklyPool &&
    xpEvents(rcC1).some((e) => e.eventName === "ConversionWeekOpened"), `week ${week}, free ${g$(free0)} → ${g$(await read<bigint>("freeTreasury"))}, gas ${rcC1.gasUsed}`);
await checkCmd("g", { STEP: "convert", TX: rcC1.transactionHash });
const rcC2 = await convert(p2.address, p2.name, 50_000n);
check("g", `${p2.name} converts 50,000 XP (the cap); nothing more is reserved`, (await read<bigint>("conversionReserved")) === APPROVED.weeklyPool, `gas ${rcC2.gasUsed}`);
check("g", `${p2.name} can't convert 1,000 more this week (AboveWeeklyCap)`,
  await reverts(pc.simulateContract({ ...xg, functionName: "convertXp", args: [1_000n], account: p2.address }), "AboveWeeklyCap"));
check("g", `${p3.name} can't convert 999 XP (BelowMinimum)`, await reverts(pc.simulateContract({ ...xg, functionName: "convertXp", args: [999n], account: p3.address }), "BelowMinimum"));
check("g", `${p3.name} can't convert more than their spendable XP (NotEnoughSpendableXp)`,
  await reverts(pc.simulateContract({ ...xg, functionName: "convertXp", args: [8_001n], account: p3.address }), "NotEnoughSpendableXp"));
await convert(p3.address, p3.name, 8_000n);
await play(UNVERIFIED, "TEN10", 50_000n, 0n);
check("g", "unverified TEN10 earns spendable XP but can't convert it (NotVerifiedHuman)",
  (await read<bigint>("spendableXp", [UNVERIFIED])) === 5_000n &&
    await reverts(pc.simulateContract({ ...xg, functionName: "convertXp", args: [5_000n], account: UNVERIFIED }), "NotVerifiedHuman"));
await impersonate(SAFE, "Safe");
const free1 = await read<bigint>("freeTreasury");
check("g", "the Safe can't withdraw reserved G$ (AmountAboveFreeTreasury), only free G$",
  await reverts(pc.simulateContract({ ...xg, functionName: "withdrawTreasury", args: [free1 + 1n], account: SAFE }), "AmountAboveFreeTreasury"), `free ${g$(free1)}`);

// ─── h. the week ends: close and claim ──────────────────────────────────────

const nextMonday = Number(await read<bigint>("weekStart", [week + 1n]));
check("h", "the week can't be closed or claimed before Monday 00:00 UTC",
  await reverts(pc.simulateContract({ ...xg, functionName: "closeWeek", args: [week], account: p1.address }), "WeekNotOver"));
clock = nextMonday + 3600;
const total = 30_000n + 50_000n + 8_000n;
const rate = APPROVED.weeklyPool / total < APPROVED.maxRatePerXp ? APPROVED.weeklyPool / total : APPROVED.maxRatePerXp;
const claims: Record<string, unknown>[] = [];
let firstClaim: Hex | null = null;
for (const [p, x] of [[p1, 30_000n], [p2, 50_000n], [p3, 8_000n]] as const) {
  const w = await impersonate(p.address, p.name);
  // G$ is a SuperToken: a wallet with a G$ stream changes balance every second, so the balance is compared
  // within one block (simulated just before vs the claim's own block) and the transfer itself is checked exactly.
  const t0 = await pc.readContract({ address: G_DOLLAR, abi: erc20, functionName: "balanceOf", args: [PROXY] });
  await networkHelpers.time.setNextBlockTimestamp(clock += 60);
  const rc = await receiptOf(await w.writeContract({ ...xg, functionName: "claimConversion", args: [[week]] }));
  firstClaim ??= rc.transactionHash;
  const paid = gTransfers(rc).filter((t) => same(t.from, PROXY));
  const ev = xpEvents(rc).filter((e) => e.eventName === "ConversionClaimed");
  const t1 = await pc.readContract({ address: G_DOLLAR, abi: erc20, functionName: "balanceOf", args: [PROXY] });
  check("h", `${p.name} claims ${x} XP × ${g$(rate)} = ${g$(x * rate)}: one G$ transfer from the game to ${p.name}, ConversionClaimed, treasury −${g$(x * rate)}`,
    rc.status === "success" && paid.length === 1 && same(paid[0].to, p.address) && paid[0].value === x * rate &&
      ev.length === 1 && ev[0].eventName === "ConversionClaimed" && ev[0].args.amount === x * rate && ev[0].args.xp === x && t0 - t1 === x * rate,
    `gas ${rc.gasUsed}`);
  claims.push({ player: p.name, xp: x, paid: x * rate, tx: rc.transactionHash, gas: rc.gasUsed });
}
await checkCmd("h", { STEP: "claim", TX: firstClaim! });
const wk = await read<readonly [bigint, bigint, bigint, bigint, boolean]>("conversionWeeks", [week]);
check("h", `the week closed at ${g$(rate)}/XP (the ceiling binds: ${g$(APPROVED.weeklyPool)} / ${total} XP is more), paying ${g$(total * rate)}`,
  wk[4] && wk[3] === rate && wk[1] === total);
check("h", "everything owed is paid: reserved is 0, and the rest of the pool is free again",
  (await read<bigint>("conversionReserved")) === 0n && (await read<bigint>("freeTreasury")) === free0 - total * rate, `free ${g$(await read<bigint>("freeTreasury"))}`);
await checkCmd("h", { STEP: "status" });

// ─── i. emergency stop ──────────────────────────────────────────────────────

await executeSafeBatch("i", await safeBatch("i", "stop"));
await play(p1.address, p1.name, 20_000n, 0n);
check("i", "after the stop (cap 0), conversions revert ConversionOff",
  (await read<bigint>("weeklyCapXp")) === 0n && await reverts(pc.simulateContract({ ...xg, functionName: "convertXp", args: [2_000n], account: p1.address }), "ConversionOff"));

// ─── j. rollback to UBI v3, then upgrade again ──────────────────────────────

const spendableBefore = await Promise.all(PLAYERS.map((p) => read<bigint>("spendableXp", [p.address])));
const stateBefore = await allPlayers();
const { tx: txRb } = await executeSafeBatch("j", await safeBatch("j", "rollback-upgrade"));
check("j", "rollback: the proxy runs UBI v3 again", same(await implAt(), PREVIOUS_IMPL));
check("j", "rollback: every field of the 5 players is unchanged", json(await allPlayers()) === json(stateBefore));
await checkCmd("j", { STEP: "rollback-upgrade", TX: txRb });
{
  const buyer = p1.address;
  const w = await impersonate(buyer, p1.name);
  const price = await pc.readContract({ ...game, functionName: "shieldPrice" });
  if ((await pc.readContract({ address: G_DOLLAR, abi: erc20, functionName: "balanceOf", args: [buyer] })) >= price) {
    await receiptOf(await w.writeContract({ address: G_DOLLAR, abi: erc20, functionName: "approve", args: [PROXY, price] }));
    const rc = await receiptOf(await w.writeContract({ ...game, functionName: "buyStreakShield" }));
    const toUbi = gTransfers(rc).filter((t) => same(t.to, UBI_SCHEME));
    check("j", "rollback: a purchase still sends exactly 5% to the UBIScheme (UBI v3 behaviour)", rc.status === "success" && toUbi.length === 1 && toUbi[0].value === (price * 500n) / 10_000n);
  }
}
await executeSafeBatch("j", await safeBatch("j", "upgrade", newImpl));
check("j", "upgrading again restores every spendable balance and the settings (storage persisted)",
  json(await Promise.all(PLAYERS.map((p) => read<bigint>("spendableXp", [p.address])))) === json(spendableBefore) && (await read<bigint>("weeklyCapXp")) === 0n && (await read<bigint>("weeklyPool")) === APPROVED.weeklyPool,
  spendableBefore.join(", "));

// ─── Report ─────────────────────────────────────────────────────────────────

const failed = checks.filter((c) => !c.pass);
console.log("\nRelease values:");
console.log(`  setConversionParams (approved) calldata, to the proxy, from the Safe: ${setParamsCalldata(APPROVED)}`);
console.log(`  upgradeToAndCall(<newImpl>, 0x) calldata: 0x4f1ef286 + <newImpl, left-padded to 32 bytes> + ${"0".repeat(62)}40 + ${"0".repeat(64)}`);
console.log(`  deploy gas ${deployGas}; claims ${claims.map((c) => `${c.player} ${c.gas}`).join(", ")}`);
if (runbookCommands.length) console.log(`  runbook commands run against the fork: ${runbookCommands.length}, ${runbookCommands.filter((c) => c.ok).length} passed`);
if (topUps.length) console.log(`  fork-only CELO gas top-ups: ${topUps.length} accounts`);
if (process.env.REPORT) {
  writeFileSync(process.env.REPORT, json({ forkBlock, forkTime, mode: NODE_MODE ? "node" : "in-process", newImpl, deployGas, week, rate, claims, runbookCommands, topUps, checks }) + "\n");
}
console.log(`\n${failed.length === 0 ? "REHEARSAL PASSED" : "REHEARSAL FAILED"}: ${checks.length - failed.length} of ${checks.length} checks passed. Nothing was broadcast to mainnet.`);
if (failed.length) process.exitCode = 1;
