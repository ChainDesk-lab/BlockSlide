/**
 * Deploys the V8 Game2048 implementation (contracts/Game2048.sol, reinitializer(8)) and writes the Safe
 * Transaction Builder batch that upgrades the live V7 proxy to it. The batch is the only output that matters
 * for the upgrade: nothing is executed here.
 *
 *   1. Dry run (read-only; sends nothing). Records the deployer's nonce in the state file:
 *        DEPLOYER=0x... npx hardhat run --build-profile production scripts/release/deploy-game2048-v8.ts
 *
 *   2. Deploy (once). Refuses if the state file already records a deployment or a pending transaction, if
 *      the deployer's nonce moved since the dry run, or if the key is not the dry run's deployer:
 *        DEPLOY=1 CELO_PRIVATE_KEY=0x... ETHERSCAN_API_KEY=... \
 *          npx hardhat run --build-profile production scripts/release/deploy-game2048-v8.ts
 *
 *   3. Finish an existing deployment (no transaction): post-deploy checks, bytecode comparison with this
 *      build, Celoscan verification, and the Safe batch. Use this to finish a deployment that was sent but
 *      whose checks or verification did not complete. CHECK_ONLY=1 runs the read-only checks and stops:
 *        USE_EXISTING=0x... CHECK_ONLY=1 npx hardhat run --build-profile production scripts/release/deploy-game2048-v8.ts
 *        USE_EXISTING=0x... ETHERSCAN_API_KEY=... \
 *          npx hardhat run --build-profile production scripts/release/deploy-game2048-v8.ts
 *
 * What is enforced:
 *   - The constructor argument is the live proxy's ubiRecipient(), and the run aborts unless that value is
 *     the UBIScheme (0x43d7…a4A1). A different value would send the 5% UBI share to the wrong address.
 *   - The proxy's owner is the team Safe, and the live implementation is the V7 build (0x368E…6EC46a).
 *   - The build uses the optimizer (enabled, 200 runs), as the production profile does.
 *   - Post-deploy (retried, because a public RPC can lag right after a deploy): the implementation has code;
 *     its runtime bytecode equals this build's, except metadata and immutable values; the two immutables hold
 *     the implementation's own address and the UBIScheme; ubiRecipient() is the UBIScheme;
 *     IMPLEMENTATION_VERSION() is 8; its initializers are disabled.
 *   - The batch is one call: upgradeToAndCall(impl, initializeV8()), re-encoded with viem and decoded back.
 *
 * Optional: RPC (default https://forno.celo.org).
 */
import hre from "hardhat";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient, createWalletClient, decodeFunctionData, encodeFunctionData, getAddress, http, keccak256, parseAbi,
  type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { CHAIN_ID, IMPL_SLOT, PROXY, SAFE, UBI_SCHEME, txBuilderBatch, type SafeCall } from "./ubiGoLive.js";

const DEPLOY = process.env.DEPLOY === "1";
const USE_EXISTING = process.env.USE_EXISTING;
const RPC = process.env.RPC ?? "https://forno.celo.org";
const DOCS = fileURLToPath(new URL("../../docs/safe-batches/", import.meta.url));
const BATCH_PATH = join(DOCS, "game2048-v8-claim.json");
const STATE_PATH = join(DOCS, "game2048-v8-deploy-state.json");
const EXPECTED_VERSION = 8n;
const CONFIRMATIONS = 5;
/// The live V7 implementation the upgrade replaces (feat/daily-game-reward, PR #114). The run aborts if the proxy
/// points anywhere else, so the batch cannot be built against an unexpected starting state.
const V7_IMPL = getAddress("0x368E4A8896590fCe3ad84a931Ee987d92f6EC46a");
const V7_INIT_VERSION = 7n;
const INITIALIZABLE_SLOT: Hex = "0xf0c57e16840df040f15088dc2f81fe391c3923bec73e23a9662efc9c229c6a00";
const UINT64_MAX = (1n << 64n) - 1n;

if (DEPLOY && USE_EXISTING) throw new Error("Use either DEPLOY=1 or USE_EXISTING, not both.");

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(label: string, fn: () => Promise<T>, ok: (v: T) => boolean, tries = 10, delayMs = 3_000): Promise<T> {
  let last: T | undefined;
  for (let i = 1; i <= tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    if (i < tries) await sleep(delayMs);
  }
  console.log(`      ${label}: still not ready after ${tries} tries`);
  return last as T;
}

type State = {
  artifactCodeHash?: string;
  deployer?: string;
  nonceAtDryRun?: number;
  dryRunAt?: string;
  pendingTx?: { hash: Hex; nonce: number; sentAt: string };
  deployments: { impl: string; tx: string; block: string; confirmedAt: string }[];
};
const readState = (): State => (existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, "utf8")) : { deployments: [] });
const writeState = (s: State) => writeFileSync(STATE_PATH, JSON.stringify(s, null, 2) + "\n");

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
// The build-info whose compiled Game2048 bytecode is exactly the artifact we will deploy. Its output also gives
// the runtime bytecode and the immutable references used by the bytecode comparison.
const buildInfoDir = join(hre.config.paths.artifacts, "build-info");
const artifactCreation = artifact.bytecode.slice(2).toLowerCase();
let optimizer: { enabled?: boolean; runs?: number } | undefined;
let runtime: { object: Hex; immutables: Record<string, { start: number; length: number }[]> } | undefined;
for (const f of readdirSync(buildInfoDir).filter((n) => n.endsWith(".json") && !n.endsWith(".output.json"))) {
  const info = JSON.parse(readFileSync(join(buildInfoDir, f), "utf8")) as {
    input?: { sources?: Record<string, unknown>; settings?: { optimizer?: { enabled?: boolean; runs?: number } } };
  };
  const src = Object.keys(info.input?.sources ?? {}).find((k) => k.endsWith("contracts/Game2048.sol"));
  if (!src) continue;
  const out = JSON.parse(readFileSync(join(buildInfoDir, f.replace(/\.json$/, ".output.json")), "utf8")) as {
    output?: { contracts?: Record<string, Record<string, { evm?: {
      bytecode?: { object?: string };
      deployedBytecode?: { object?: string; immutableReferences?: Record<string, { start: number; length: number }[]> };
    } }>> };
  };
  const c = out.output?.contracts?.[src]?.Game2048?.evm;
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
check("local build has dailyProgress, claimDailyRewards, claimableDailyRewards, initializeV8 and IMPLEMENTATION_VERSION",
  ["dailyProgress", "claimDailyRewards", "claimableDailyRewards", "initializeV8", "IMPLEMENTATION_VERSION"].every((n) => abiNames.has(n)));
const artifactCodeHash = keccak256(artifact.bytecode as Hex);
console.log(`      creation code length: ${(artifact.bytecode.length - 2) / 2} bytes; code hash ${artifactCodeHash}`);
check("constructor argument equals the UBIScheme", getAddress(liveUbiRecipient) === getAddress(UBI_SCHEME), liveUbiRecipient);

if (failures.length) throw new Error(`Local build checks failed: ${failures.join("; ")}. Nothing deployed.`);

/** Compares runtime bytecode with this build, ignoring the metadata tail and the immutable slots (checked by value). */
function compareRuntime(impl: Address, live: Hex): { ok: boolean; codeBytes: number; diffs: number; immutableOk: boolean } {
  const built = Buffer.from(runtime!.object.slice(2), "hex");
  const got = Buffer.from(live.slice(2), "hex");
  const metaLen = (b: Buffer) => b.readUInt16BE(b.length - 2) + 2;
  const bl = built.length - metaLen(built), ll = got.length - metaLen(got);
  const b = Buffer.from(built.subarray(0, bl)), l = Buffer.from(got.subarray(0, ll));
  const ranges = Object.values(runtime!.immutables).flat();
  const immutableOk = ranges.length > 0 && ranges.every(({ start, length }) => {
    const word = l.subarray(start, start + length).toString("hex");
    return word.length === 64 && (word.slice(24) === impl.slice(2).toLowerCase() || word.slice(24) === UBI_SCHEME.slice(2).toLowerCase());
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
    for (const d of state.deployments) console.log(`        ${d.impl} (tx ${d.tx})`);
  }
  writeState({ ...state, artifactCodeHash, deployer: deployerAddr, nonceAtDryRun: nonce, dryRunAt: new Date().toISOString() });
  console.log(`\nDry run: nothing deployed. Recorded deployer ${deployerAddr} at nonce ${nonce} in ${STATE_PATH}.`);
  console.log("Dry run passed only if every check above is PASS. Then run the DEPLOY=1 command with the same build.");
  if (failures.length) process.exit(1);
  process.exit(0);
}

// ─── 4. Deploy (DEPLOY=1) ─────────────────────────────────────────────────────

let impl: Address;
if (DEPLOY) {
  const state = readState();
  if (state.deployments.length) {
    throw new Error(`State file already records a deployment (${state.deployments.map((d) => d.impl).join(", ")}). Never deploy twice; use USE_EXISTING to finish one.`);
  }
  if (state.pendingTx) {
    throw new Error(`A deploy was already sent (tx ${state.pendingTx.hash}, nonce ${state.pendingTx.nonce}). Wait for it, then use USE_EXISTING with the address from its receipt. Not sending again.`);
  }
  if (!state.dryRunAt || !state.deployer || state.nonceAtDryRun === undefined) {
    throw new Error("No dry run is recorded. Run the dry run (DEPLOYER=0x...) first.");
  }
  if (state.artifactCodeHash !== artifactCodeHash) {
    throw new Error("The build changed since the dry run. Run the dry run again.");
  }
  const key = process.env.CELO_PRIVATE_KEY;
  if (!key) throw new Error("Set CELO_PRIVATE_KEY to the deployer key (pays gas only; it has no rights over the proxy)");
  const account = privateKeyToAccount(key as Hex);
  if (getAddress(account.address) !== getAddress(state.deployer)) {
    throw new Error(`The key is ${account.address}, but the dry run recorded ${state.deployer}. Not deploying.`);
  }
  const nonceNow = await pc.getTransactionCount({ address: account.address, blockTag: "pending" });
  if (nonceNow !== state.nonceAtDryRun) {
    throw new Error(`The deployer's nonce moved from ${state.nonceAtDryRun} (dry run) to ${nonceNow}. Something else was sent. Run the dry run again before deploying.`);
  }
  const wallet = createWalletClient({ account, chain: celo, transport: http(RPC, { timeout: 30_000 }) });
  console.log(`\nDeploying from ${account.address} at nonce ${nonceNow} with constructor argument ${liveUbiRecipient} ...`);
  const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode as Hex, args: [liveUbiRecipient] });
  // Recorded before waiting: an interrupted run shows the pending transaction and cannot send a second one.
  writeState({ ...state, pendingTx: { hash, nonce: nonceNow, sentAt: new Date().toISOString() } });
  console.log(`Sent ${hash}. Waiting for the receipt and ${CONFIRMATIONS} confirmations ...`);
  const receipt = await pc.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS, timeout: 600_000 });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deployment failed: ${hash}`);
  impl = getAddress(receipt.contractAddress);
  const after = readState();
  writeState({ ...after, pendingTx: undefined, deployments: [...after.deployments, { impl, tx: hash, block: receipt.blockNumber.toString(), confirmedAt: new Date().toISOString() }] });
  console.log(`Deployed implementation: ${impl} (tx ${hash}, block ${receipt.blockNumber})`);
} else {
  const addr = USE_EXISTING!;
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) throw new Error("USE_EXISTING must be an address");
  impl = getAddress(addr);
  const recorded = readState().deployments.some((d) => getAddress(d.impl) === impl);
  console.log(`\nFinishing existing implementation ${impl} (${recorded ? "recorded in the state file" : "NOT recorded in the state file"}). No transaction is sent.`);
}

// ─── 5. Post-deploy checks (retried: a public RPC can lag right after a deploy) ─

failures.length = 0;
const code = await retry("getCode", () => pc.getCode({ address: impl }), (c) => !!c && c !== "0x");
check("implementation has code", !!code && code !== "0x", `${code ? (code.length - 2) / 2 : 0} bytes`);
const cmp = compareRuntime(impl, code as Hex);
check("runtime bytecode equals this build (metadata and immutables excluded)", cmp.ok, `${cmp.codeBytes} code bytes, ${cmp.diffs} differing`);
check("immutables hold the implementation's own address and the UBIScheme", cmp.immutableOk);
const implUbi = getAddress(await retry("ubiRecipient", () => pc.readContract({ address: impl, abi: proxyAbi, functionName: "ubiRecipient" }), () => true));
check("implementation ubiRecipient() is the UBIScheme", implUbi === getAddress(UBI_SCHEME), implUbi);
const version = await retry("IMPLEMENTATION_VERSION", () => pc.readContract({ address: impl, abi: proxyAbi, functionName: "IMPLEMENTATION_VERSION" }), () => true);
check("implementation IMPLEMENTATION_VERSION() is 8", version === EXPECTED_VERSION, String(version));
const initRaw = BigInt((await retry("initializable slot", () => pc.getStorageAt({ address: impl, slot: INITIALIZABLE_SLOT }), () => true)) ?? "0x0");
check("implementation initializers are disabled (cannot be initialized directly)", (initRaw & UINT64_MAX) === UINT64_MAX);
if (failures.length) throw new Error(`Post-deploy checks failed for ${impl}: ${failures.join("; ")}. Batch NOT written; do not upgrade to this address.`);
if (process.env.CHECK_ONLY === "1") {
  console.log("\nCHECK_ONLY=1: post-deploy checks passed. Stopping before Celoscan and the batch (nothing sent, nothing written).");
  process.exit(0);
}

// ─── 6. Verify on Celoscan (the batch is written only after this succeeds) ────

console.log("\nVerifying on Celoscan ...");
execFileSync("npx", ["hardhat", "--build-profile", "production", "verify", "--network", "celoReadOnly", impl, liveUbiRecipient], { stdio: "inherit" });

// ─── 7. Safe batch: upgradeToAndCall(impl, initializeV8()) ────────────────────

const initData = encodeFunctionData({ abi: proxyAbi, functionName: "initializeV8", args: [] });
const data = encodeFunctionData({ abi: proxyAbi, functionName: "upgradeToAndCall", args: [impl, initData] });
const decoded = decodeFunctionData({ abi: proxyAbi, data });
if (decoded.functionName !== "upgradeToAndCall" || getAddress(decoded.args[0] as Address) !== impl || decoded.args[1] !== initData) {
  throw new Error("re-encoded upgrade calldata does not decode back to the implementation");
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
