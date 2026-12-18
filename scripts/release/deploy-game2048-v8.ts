/**
 * Deploys the V8 Game2048 implementation (contracts/Game2048.sol, reinitializer(8)) and writes the Safe
 * Transaction Builder batch that upgrades the live V7 proxy to it. Prepared for the owner to run; the default
 * run only reads the chain and sends nothing.
 *
 *   npx hardhat run --build-profile production scripts/release/deploy-game2048-v8.ts
 *       Read-only checks and a dry run. Prints the constructor argument and the local build's checks.
 *
 *   DEPLOY=1 CELO_PRIVATE_KEY=0x... ETHERSCAN_API_KEY=... \
 *     npx hardhat run --build-profile production scripts/release/deploy-game2048-v8.ts
 *       Deploys the implementation, verifies it on Celoscan, runs the post-deploy checks, and only then
 *       replaces the placeholder in docs/safe-batches/game2048-v8-claim.json with the real calldata.
 *
 * What is enforced:
 *   - The constructor argument is the live proxy's ubiRecipient(), and the run aborts unless that value is
 *     the UBIScheme (0x43d7…a4A1). A different value would send the 5% UBI share to the wrong address.
 *   - The proxy's owner is the team Safe. Otherwise the batch could not be executed by the signers.
 *   - The build uses the optimizer (enabled, 200 runs), as the production profile does. Verification on
 *     Celoscan only matches with the same settings.
 *   - After deployment: the implementation has code, ubiRecipient() is the UBIScheme,
 *     IMPLEMENTATION_VERSION() is 8, and its initializers are disabled (version slot = type(uint64).max).
 *   - The batch is one call: upgradeToAndCall(impl, initializeV8()). The calldata is re-encoded with
 *     viem, not string-replaced, because the zero address sits inside it.
 *
 * Optional: RPC (default https://forno.celo.org).
 */
import hre from "hardhat";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient, createWalletClient, decodeFunctionData, encodeFunctionData, getAddress, http, parseAbi,
  type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { CHAIN_ID, IMPL_SLOT, PROXY, SAFE, UBI_SCHEME, txBuilderBatch, type SafeCall } from "./ubiGoLive.js";

const DEPLOY = process.env.DEPLOY === "1";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const BATCH_PATH = fileURLToPath(new URL("../../docs/safe-batches/game2048-v8-claim.json", import.meta.url));
const EXPECTED_VERSION = 8n;
/// The live V7 implementation the upgrade replaces (feat/daily-game-reward, PR #114). The run aborts if the proxy
/// points anywhere else, so the batch cannot be built against an unexpected starting state.
const V7_IMPL = getAddress("0x368E4A8896590fCe3ad84a931Ee987d92f6EC46a");
const V7_INIT_VERSION = 7n;
const INITIALIZABLE_SLOT: Hex = "0xf0c57e16840df040f15088dc2f81fe391c3923bec73e23a9662efc9c229c6a00";
const UINT64_MAX = (1n << 64n) - 1n;

const proxyAbi = parseAbi([
  "function owner() view returns (address)",
  "function ubiRecipient() view returns (address)",
  "function IMPLEMENTATION_VERSION() view returns (uint256)",
  "function initializeV8()",
  "function upgradeToAndCall(address newImplementation, bytes data) payable",
]);

const pc = createPublicClient({ chain: celo, transport: http(RPC, { timeout: 30_000 }) });
const failures: string[] = [];
const check = (name: string, pass: boolean, detail = "") => {
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!pass) failures.push(name);
};

// ─── 1. Read-only checks on the live proxy ────────────────────────────────────

const chainId = await pc.getChainId();
if (chainId !== CHAIN_ID) throw new Error(`RPC ${RPC} is chain ${chainId}, not Celo mainnet (${CHAIN_ID})`);

const liveUbiRecipient = getAddress(await pc.readContract({ address: PROXY, abi: proxyAbi, functionName: "ubiRecipient" }));
check("live proxy ubiRecipient() is the UBIScheme (constructor argument source)", liveUbiRecipient === getAddress(UBI_SCHEME), liveUbiRecipient);
const liveOwner = getAddress(await pc.readContract({ address: PROXY, abi: proxyAbi, functionName: "owner" }));
check("live proxy owner is the team Safe", liveOwner === getAddress(SAFE), liveOwner);
const liveInitRaw = BigInt((await pc.getStorageAt({ address: PROXY, slot: INITIALIZABLE_SLOT })) ?? "0x0");
check("live proxy is at initializer version 7 (V7 applied; reinitializer(8) is the next step)", (liveInitRaw & UINT64_MAX) === V7_INIT_VERSION, String(liveInitRaw & UINT64_MAX));
const liveImpl = getAddress(`0x${(await pc.getStorageAt({ address: PROXY, slot: IMPL_SLOT }))!.slice(26)}`);
console.log(`      live implementation: ${liveImpl}`);
check("live implementation is the V7 build this upgrade expects", liveImpl === V7_IMPL, liveImpl);

if (failures.length) {
  throw new Error(`Live proxy checks failed: ${failures.join("; ")}. Nothing deployed, batch not written.`);
}

// ─── 2. Local build ───────────────────────────────────────────────────────────

const artifact = await hre.artifacts.readArtifact("Game2048");
// The build profile comes from the command line; the production profile is the one the reviewed build used.
const profileArg = process.argv.includes("--build-profile") && process.argv[process.argv.indexOf("--build-profile") + 1] === "production";
// The build-info whose compiled Game2048 bytecode is exactly the artifact we will deploy, and its optimizer settings.
const buildInfoDir = join(hre.config.paths.artifacts, "build-info");
const artifactCreation = artifact.bytecode.slice(2).toLowerCase();
let optimizer: { enabled?: boolean; runs?: number } | undefined;
let matched = false;
for (const f of readdirSync(buildInfoDir).filter((n) => n.endsWith(".json") && !n.endsWith(".output.json"))) {
  const info = JSON.parse(readFileSync(join(buildInfoDir, f), "utf8")) as {
    input?: { sources?: Record<string, unknown>; settings?: { optimizer?: { enabled?: boolean; runs?: number } } };
  };
  const src = Object.keys(info.input?.sources ?? {}).find((k) => k.endsWith("contracts/Game2048.sol"));
  if (!src) continue;
  const out = JSON.parse(readFileSync(join(buildInfoDir, f.replace(/\.json$/, ".output.json")), "utf8")) as {
    output?: { contracts?: Record<string, Record<string, { evm?: { bytecode?: { object?: string } } }>> };
  };
  const compiled = out.output?.contracts?.[src]?.Game2048?.evm?.bytecode?.object;
  if (compiled?.toLowerCase() === artifactCreation) { optimizer = info.input?.settings?.optimizer; matched = true; break; }
}
check("the artifact to deploy matches a build-info from this compile", matched);
check("run uses --build-profile production", profileArg);
check("the artifact's build: optimizer enabled, 200 runs", optimizer?.enabled === true && optimizer?.runs === 200, JSON.stringify(optimizer ?? {}));
const abiNames = new Set(artifact.abi.filter((x) => x.type === "function").map((x) => (x as { name: string }).name));
check("local build has dailyProgress, claimDailyRewards, claimableDailyRewards, initializeV8 and IMPLEMENTATION_VERSION",
  ["dailyProgress", "claimDailyRewards", "claimableDailyRewards", "initializeV8", "IMPLEMENTATION_VERSION"].every((n) => abiNames.has(n)));
console.log(`      creation code length: ${(artifact.bytecode.length - 2) / 2} bytes`);

const constructorArg = liveUbiRecipient;
check("constructor argument equals the UBIScheme", getAddress(constructorArg) === getAddress(UBI_SCHEME), constructorArg);

if (failures.length) throw new Error(`Local build checks failed: ${failures.join("; ")}. Nothing deployed.`);

if (!DEPLOY) {
  console.log("\nDry run: nothing deployed, batch not written.");
  console.log(`To deploy: DEPLOY=1 CELO_PRIVATE_KEY=0x... ETHERSCAN_API_KEY=... npx hardhat run --build-profile production scripts/release/deploy-game2048-v8.ts`);
  process.exit(0);
}

// ─── 3. Deploy ────────────────────────────────────────────────────────────────

const key = process.env.CELO_PRIVATE_KEY;
if (!key) throw new Error("Set CELO_PRIVATE_KEY to the deployer key (pays gas only; it has no rights over the proxy)");
const wallet = createWalletClient({ account: privateKeyToAccount(key as Hex), chain: celo, transport: http(RPC, { timeout: 30_000 }) });
console.log(`\nDeploying from ${wallet.account.address} with constructor argument ${constructorArg} ...`);
const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode as Hex, args: [constructorArg] });
const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 300_000 });
if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deployment failed: ${hash}`);
const impl = getAddress(receipt.contractAddress);
console.log(`Deployed implementation: ${impl} (tx ${hash})`);

// ─── 4. Post-deploy checks ────────────────────────────────────────────────────

failures.length = 0;
const code = await pc.getCode({ address: impl });
check("implementation has code", !!code && code !== "0x");
const implUbi = getAddress(await pc.readContract({ address: impl, abi: proxyAbi, functionName: "ubiRecipient" }));
check("implementation ubiRecipient() is the UBIScheme", implUbi === getAddress(UBI_SCHEME), implUbi);
const version = await pc.readContract({ address: impl, abi: proxyAbi, functionName: "IMPLEMENTATION_VERSION" });
check("implementation IMPLEMENTATION_VERSION() is 8", version === EXPECTED_VERSION, String(version));
const initRaw = BigInt((await pc.getStorageAt({ address: impl, slot: INITIALIZABLE_SLOT })) ?? "0x0");
check("implementation initializers are disabled (cannot be initialized directly)", (initRaw & UINT64_MAX) === UINT64_MAX);
if (failures.length) throw new Error(`Post-deploy checks failed for ${impl}: ${failures.join("; ")}. Batch NOT written; do not upgrade to this address.`);

// ─── 5. Verify on Celoscan (the JSON is written only after this succeeds) ─────

console.log("\nVerifying on Celoscan ...");
execFileSync("npx", ["hardhat", "--build-profile", "production", "verify", "--network", "celoReadOnly", impl, constructorArg], { stdio: "inherit" });

// ─── 6. Safe batch: upgradeToAndCall(impl, initializeV8()) ────────────────────

const initData = encodeFunctionData({ abi: proxyAbi, functionName: "initializeV8", args: [] });
const data = encodeFunctionData({ abi: proxyAbi, functionName: "upgradeToAndCall", args: [impl, initData] });
const decoded = decodeFunctionData({ abi: proxyAbi, data });
if (decoded.functionName !== "upgradeToAndCall" || getAddress(decoded.args[0] as Address) !== impl || decoded.args[1] !== initData) {
  throw new Error("re-encoded upgrade calldata does not decode back to the deployed implementation");
}

const call: SafeCall = {
  to: PROXY,
  value: 0n,
  data,
  name: "BlockSlide: upgrade Game2048 to V8 (daily reward claimed on your profile)",
  description: `upgradeToAndCall(${impl}, initializeV8()) on the Game2048 proxy ${PROXY}. `
    + "Daily rewards are now earned at submit and paid by claimDailyRewards(). Sets the claim window to 7 days. "
    + "Nothing is transferred by this call. Value 0.",
};
writeFileSync(BATCH_PATH, JSON.stringify(txBuilderBatch(call), null, 2) + "\n");
console.log(`\nWrote ${BATCH_PATH} with implementation ${impl}.`);
console.log("Next: the Safe signers import the file in Safe{Wallet} > Apps > Transaction Builder. Nothing has been executed.");
