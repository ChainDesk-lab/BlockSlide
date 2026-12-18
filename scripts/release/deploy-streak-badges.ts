/**
 * Deploys BlockSlideStreakBadges (contracts/BlockSlideStreakBadges.sol): a separate, soulbound ERC-1155 that mints
 * a daily-streak badge (tiers 3, 7, 14, 30) when the caller's current streak on the live Game2048 proxy is at
 * least the tier. It does not upgrade Game2048 and needs no Safe batch: the Safe is the owner from construction.
 *
 *   1. Dry run (read-only; sends nothing). Records the deployer's nonce in the state file:
 *        DEPLOYER=0x... METADATA_BASE=https://.../streak/ npx hardhat run --build-profile production scripts/release/deploy-streak-badges.ts
 *
 *   2. Deploy (once). Refuses if the state file already records a deployment or a pending transaction, if the
 *      deployer's nonce moved since the dry run, if the key is not the dry run's deployer, or if the build changed:
 *        DEPLOY=1 CELO_PRIVATE_KEY=0x... METADATA_BASE=https://.../streak/ ETHERSCAN_API_KEY=... \
 *          npx hardhat run --build-profile production scripts/release/deploy-streak-badges.ts
 *
 *   3. Finish an existing deployment (no transaction): USE_EXISTING=0x... (CHECK_ONLY=1 stops before verification).
 *
 * What is enforced:
 *   - The live proxy at PROXY is reachable on Celo mainnet and its owner is the team Safe.
 *   - The build uses the production profile with the optimizer enabled (200 runs).
 *   - Constructor args: game = the Game2048 proxy, owner = the team Safe, metadataBase = METADATA_BASE (https or ipfs).
 *   - Post-deploy (retried, because a public RPC can lag right after a deploy): code exists; runtime bytecode equals
 *     this build, ignoring the metadata tail and the immutable `game` slot; game() is the proxy; owner() is the Safe;
 *     uri(3) starts with METADATA_BASE; the streak view is callable through the proxy and an address with no
 *     streak reads 0; the implementation's tier constants are 3, 7, 14, 30.
 *   - Nothing is transferred. The contract has no owner power beyond setMetadataBase.
 *
 * Optional: RPC (default https://forno.celo.org). Writes docs/safe-batches/streak-badges-deploy-state.json.
 */
import hre from "hardhat";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient, createWalletClient, getAddress, http, keccak256, parseAbi,
  type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { CHAIN_ID, PROXY, SAFE } from "./ubiGoLive.js";

const DEPLOY = process.env.DEPLOY === "1";
const USE_EXISTING = process.env.USE_EXISTING;
const CHECK_ONLY = process.env.CHECK_ONLY === "1";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const METADATA_BASE = process.env.METADATA_BASE ?? "";
const STATE_PATH = fileURLToPath(new URL("../../docs/safe-batches/streak-badges-deploy-state.json", import.meta.url));
const CONFIRMATIONS = 5;
const CONTRACT = "BlockSlideStreakBadges";
const SOURCE_SUFFIX = `contracts/${CONTRACT}.sol`;

if (DEPLOY && USE_EXISTING) throw new Error("Use either DEPLOY=1 or USE_EXISTING, not both.");
if (!/^(https|ipfs):\/\/.+\/$/.test(METADATA_BASE)) {
  throw new Error("Set METADATA_BASE to the badge metadata base URL ending in '/' (https://... or ipfs://...).");
}

const badgeAbi = parseAbi([
  "function game() view returns (address)",
  "function owner() view returns (address)",
  "function uri(uint256 tier) view returns (string)",
  "function TIER_3() view returns (uint256)",
  "function TIER_7() view returns (uint256)",
  "function TIER_14() view returns (uint256)",
  "function TIER_30() view returns (uint256)",
  "function isClaimable(address player, uint256 tier) view returns (bool)",
]);
const proxyAbi = parseAbi(["function owner() view returns (address)", "function streakCount(address) view returns (uint256)"]);

const pc = createPublicClient({ chain: celo, transport: http(RPC, { timeout: 30_000 }) });
const failures: string[] = [];
const check = (name: string, pass: boolean, detail = "") => {
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!pass) failures.push(name);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 10, delayMs = 3_000): Promise<T> {
  let last: T | undefined;
  for (let i = 1; i <= tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    if (i < tries) await sleep(delayMs);
  }
  return last as T;
}

type State = {
  artifactCodeHash?: string;
  deployer?: string;
  nonceAtDryRun?: number;
  dryRunAt?: string;
  pendingTx?: { hash: Hex; nonce: number; sentAt: string };
  deployments: { badges: string; tx: string; block: string; confirmedAt: string }[];
};
const readState = (): State => (existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, "utf8")) : { deployments: [] });
const writeState = (s: State) => writeFileSync(STATE_PATH, JSON.stringify(s, null, 2) + "\n");

// ─── 1. Live chain checks (read-only) ─────────────────────────────────────────

const chainId = await pc.getChainId();
if (chainId !== CHAIN_ID) throw new Error(`RPC ${RPC} is chain ${chainId}, not Celo mainnet (${CHAIN_ID})`);
const liveOwner = getAddress(await pc.readContract({ address: PROXY, abi: proxyAbi, functionName: "owner" }));
check("live Game2048 proxy owner is the team Safe", liveOwner === getAddress(SAFE), liveOwner);
const liveNoStreak = await pc.readContract({ address: PROXY, abi: proxyAbi, functionName: "streakCount", args: ["0x000000000000000000000000000000000000dEaD"] });
check("live proxy streakCount() is callable", typeof liveNoStreak === "bigint", String(liveNoStreak));

if (failures.length) throw new Error(`Live checks failed: ${failures.join("; ")}. Nothing deployed.`);

// ─── 2. Local build ───────────────────────────────────────────────────────────

const artifact = await hre.artifacts.readArtifact(CONTRACT);
const profileArg = process.argv.includes("--build-profile") && process.argv[process.argv.indexOf("--build-profile") + 1] === "production";
const buildInfoDir = join(hre.config.paths.artifacts, "build-info");
const artifactCreation = artifact.bytecode.slice(2).toLowerCase();
let optimizer: { enabled?: boolean; runs?: number } | undefined;
let runtime: { object: Hex; immutables: Record<string, { start: number; length: number }[]> } | undefined;
for (const f of readdirSync(buildInfoDir).filter((n) => n.endsWith(".json") && !n.endsWith(".output.json"))) {
  const info = JSON.parse(readFileSync(join(buildInfoDir, f), "utf8")) as {
    input?: { sources?: Record<string, unknown>; settings?: { optimizer?: { enabled?: boolean; runs?: number } } };
  };
  const src = Object.keys(info.input?.sources ?? {}).find((k) => k.endsWith(SOURCE_SUFFIX));
  if (!src) continue;
  const out = JSON.parse(readFileSync(join(buildInfoDir, f.replace(/\.json$/, ".output.json")), "utf8")) as {
    output?: { contracts?: Record<string, Record<string, { evm?: {
      bytecode?: { object?: string };
      deployedBytecode?: { object?: string; immutableReferences?: Record<string, { start: number; length: number }[]> };
    } }>> };
  };
  const c = out.output?.contracts?.[src]?.[CONTRACT]?.evm;
  if (c?.bytecode?.object?.toLowerCase() === artifactCreation) {
    optimizer = info.input?.settings?.optimizer;
    runtime = { object: `0x${c.deployedBytecode?.object ?? ""}` as Hex, immutables: c.deployedBytecode?.immutableReferences ?? {} };
    break;
  }
}
check("the artifact to deploy matches a build-info from this compile", !!runtime);
check("run uses --build-profile production", profileArg);
check("the artifact's build: optimizer enabled, 200 runs", optimizer?.enabled === true && optimizer?.runs === 200, JSON.stringify(optimizer ?? {}));
const abiNames = new Set(artifact.abi.filter((x) => x.type === "function").map((x) => (x as { name: string }).name));
check("local build has claim, isClaimable, uri and setMetadataBase", ["claim", "isClaimable", "uri", "setMetadataBase"].every((n) => abiNames.has(n)));
const artifactCodeHash = keccak256(artifact.bytecode as Hex);
console.log(`      creation code length: ${(artifact.bytecode.length - 2) / 2} bytes; code hash ${artifactCodeHash}`);

if (failures.length) throw new Error(`Local build checks failed: ${failures.join("; ")}. Nothing deployed.`);

/** Compares runtime bytecode with this build, ignoring the metadata tail and the immutable `game` slot. */
function compareRuntime(live: Hex): { ok: boolean; codeBytes: number; diffs: number; immutableOk: boolean } {
  const built = Buffer.from(runtime!.object.slice(2), "hex");
  const got = Buffer.from(live.slice(2), "hex");
  const metaLen = (b: Buffer) => b.readUInt16BE(b.length - 2) + 2;
  const bl = built.length - metaLen(built), ll = got.length - metaLen(got);
  const b = Buffer.from(built.subarray(0, bl)), l = Buffer.from(got.subarray(0, ll));
  const ranges = Object.values(runtime!.immutables).flat();
  const immutableOk = ranges.length > 0 && ranges.every(({ start, length }) => {
    const word = l.subarray(start, start + length).toString("hex");
    return word.length === 64 && word.slice(24) === PROXY.slice(2).toLowerCase();
  });
  for (const { start, length } of ranges) { b.fill(0, start, start + length); l.fill(0, start, start + length); }
  let diffs = 0;
  for (let i = 0; i < Math.min(b.length, l.length); i++) if (b[i] !== l[i]) diffs++;
  return { ok: bl === ll && diffs === 0 && immutableOk, codeBytes: bl, diffs, immutableOk };
}

// ─── 3. Dry run ───────────────────────────────────────────────────────────────

if (!DEPLOY && !USE_EXISTING) {
  const deployer = process.env.DEPLOYER;
  if (!deployer) throw new Error("Set DEPLOYER=0x... (the address that will send the deploy) so the dry run can record its nonce.");
  const deployerAddr = getAddress(deployer);
  const nonce = await pc.getTransactionCount({ address: deployerAddr, blockTag: "pending" });
  const state = readState();
  if (state.deployments.length) {
    console.log(`      state file already records ${state.deployments.length} deployment(s):`);
    for (const d of state.deployments) console.log(`        ${d.badges} (tx ${d.tx})`);
  }
  writeState({ ...state, artifactCodeHash, deployer: deployerAddr, nonceAtDryRun: nonce, dryRunAt: new Date().toISOString() });
  console.log(`\nDry run: nothing deployed. Recorded deployer ${deployerAddr} at nonce ${nonce} in ${STATE_PATH}.`);
  console.log("Dry run passed only if every check above is PASS. Then run the DEPLOY=1 command with the same build.");
  process.exit(failures.length ? 1 : 0);
}

// ─── 4. Deploy (DEPLOY=1) or adopt an existing address ────────────────────────

let badges: Address;
if (DEPLOY) {
  const state = readState();
  if (state.deployments.length) {
    throw new Error(`State file already records a deployment (${state.deployments.map((d) => d.badges).join(", ")}). Never deploy twice; use USE_EXISTING to finish one.`);
  }
  if (state.pendingTx) {
    throw new Error(`A deploy was already sent (tx ${state.pendingTx.hash}, nonce ${state.pendingTx.nonce}). Wait for it, then use USE_EXISTING. Not sending again.`);
  }
  if (!state.dryRunAt || !state.deployer || state.nonceAtDryRun === undefined) {
    throw new Error("No dry run is recorded. Run the dry run (DEPLOYER=0x...) first.");
  }
  if (state.artifactCodeHash !== artifactCodeHash) {
    throw new Error("The build changed since the dry run. Run the dry run again.");
  }
  const key = process.env.CELO_PRIVATE_KEY;
  if (!key) throw new Error("Set CELO_PRIVATE_KEY to the deployer key (pays gas only; it has no rights over the badges).");
  const account = privateKeyToAccount(key as Hex);
  if (getAddress(account.address) !== getAddress(state.deployer)) {
    throw new Error(`The key is ${account.address}, but the dry run recorded ${state.deployer}. Not deploying.`);
  }
  const nonceNow = await pc.getTransactionCount({ address: account.address, blockTag: "pending" });
  if (nonceNow !== state.nonceAtDryRun) {
    throw new Error(`The deployer's nonce moved from ${state.nonceAtDryRun} (dry run) to ${nonceNow}. Run the dry run again before deploying.`);
  }
  const wallet = createWalletClient({ account, chain: celo, transport: http(RPC, { timeout: 30_000 }) });
  console.log(`\nDeploying from ${account.address} at nonce ${nonceNow}: game=${PROXY}, owner=${SAFE}, metadataBase=${METADATA_BASE}`);
  const hash = await wallet.deployContract({
    abi: artifact.abi, bytecode: artifact.bytecode as Hex, args: [PROXY, SAFE, METADATA_BASE],
  });
  // Recorded before waiting: an interrupted run shows the pending transaction and cannot send a second one.
  writeState({ ...state, pendingTx: { hash, nonce: nonceNow, sentAt: new Date().toISOString() } });
  console.log(`Sent ${hash}. Waiting for the receipt and ${CONFIRMATIONS} confirmations ...`);
  const receipt = await pc.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS, timeout: 600_000 });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deployment failed: ${hash}`);
  badges = getAddress(receipt.contractAddress);
  const after = readState();
  writeState({
    ...after, pendingTx: undefined,
    deployments: [...after.deployments, { badges, tx: hash, block: receipt.blockNumber.toString(), confirmedAt: new Date().toISOString() }],
  });
  console.log(`Deployed BlockSlideStreakBadges: ${badges} (tx ${hash}, block ${receipt.blockNumber})`);
} else {
  const addr = USE_EXISTING!;
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) throw new Error("USE_EXISTING must be an address");
  badges = getAddress(addr);
  const recorded = readState().deployments.some((d) => getAddress(d.badges) === badges);
  console.log(`\nChecking existing deployment ${badges} (${recorded ? "recorded in the state file" : "NOT recorded in the state file"}). No transaction is sent.`);
}

// ─── 5. Post-deploy checks (retried: a public RPC can lag right after a deploy) ─

failures.length = 0;
const code = await retry(() => pc.getCode({ address: badges }), (c) => !!c && c !== "0x");
check("contract has code", !!code && code !== "0x", `${code ? (code.length - 2) / 2 : 0} bytes`);
const cmp = compareRuntime(code as Hex);
check("runtime bytecode equals this build (metadata and immutable game slot excluded)", cmp.ok, `${cmp.codeBytes} code bytes, ${cmp.diffs} differing`);
const gameAddr = getAddress(await retry(() => pc.readContract({ address: badges, abi: badgeAbi, functionName: "game" }), () => true));
check("game() is the Game2048 proxy", gameAddr === getAddress(PROXY), gameAddr);
const ownerAddr = getAddress(await retry(() => pc.readContract({ address: badges, abi: badgeAbi, functionName: "owner" }), () => true));
check("owner() is the team Safe", ownerAddr === getAddress(SAFE), ownerAddr);
const uri3 = await retry(() => pc.readContract({ address: badges, abi: badgeAbi, functionName: "uri", args: [3n] }), (u) => u.length > 0);
check("uri(3) uses METADATA_BASE", uri3.startsWith(METADATA_BASE), uri3);
const tiers = await Promise.all([
  pc.readContract({ address: badges, abi: badgeAbi, functionName: "TIER_3" }),
  pc.readContract({ address: badges, abi: badgeAbi, functionName: "TIER_7" }),
  pc.readContract({ address: badges, abi: badgeAbi, functionName: "TIER_14" }),
  pc.readContract({ address: badges, abi: badgeAbi, functionName: "TIER_30" }),
]);
check("tier constants are 3, 7, 14, 30", tiers.join(",") === "3,7,14,30", tiers.join(","));
const claimable = await pc.readContract({ address: badges, abi: badgeAbi, functionName: "isClaimable", args: ["0x000000000000000000000000000000000000dEaD", 3n] });
check("isClaimable reads the live streak (no streak -> false)", claimable === false);
if (failures.length) throw new Error(`Post-deploy checks failed for ${badges}: ${failures.join("; ")}. Do not set BADGES_ADDRESS to this address.`);

if (CHECK_ONLY) {
  console.log("\nCHECK_ONLY=1: post-deploy checks passed. Stopping before Celoscan (nothing sent, nothing written).");
  process.exit(0);
}

console.log("\nVerifying on Celoscan ...");
execFileSync("npx", [
  "hardhat", "--build-profile", "production", "verify", "--network", "celoReadOnly", badges, PROXY, SAFE, METADATA_BASE,
], { stdio: "inherit" });

console.log(`\nDone. streak badges address: ${badges}`);
console.log("Next: set the streak-badges address in frontend/src/lib/constants.ts (currently null). Nothing has been executed by this script beyond the deploy itself.");
