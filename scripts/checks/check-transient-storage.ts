/**
 * Does Celo mainnet support EIP-1153 transient storage (TSTORE/TLOAD)? The UBI upgrade needs it: its
 * nonReentrant guard (OpenZeppelin ReentrancyGuardTransient) keeps its lock in transient storage, and the
 * live V6 implementation has never used these opcodes.
 *
 * A Hardhat fork alone can't answer this: it replays Celo's state on Hardhat's own EVM, which runs
 * TSTORE/TLOAD whatever Celo's nodes do. So the check has three parts, and only parts 1 and 3 run on
 * Celo's own nodes:
 *
 *   1. Celo's nodes (read-only eth_call, no transaction): bytecode that does TSTORE then TLOAD returns the
 *      stored value. Control: an undefined opcode (0x0c) is rejected, so the probe would notice missing
 *      support instead of passing silently.
 *   2. A Hardhat fork of Celo mainnet: TransientStorageProbe is deployed and called in real (fork)
 *      transactions. A value is visible within the transaction, including to a nested call, and is gone
 *      in the next transaction.
 *   3. Celo's nodes again, running the NEW implementation's code: the implementation is deployed on the
 *      fork to get its exact runtime code, then a read-only call to the live proxy overrides its
 *      implementation slot with that code (state override: nothing is written) and buys a streak shield as
 *      a real player. The purchase passes through nonReentrant (TLOAD + TSTORE) on Celo's node. Where the
 *      RPC offers eth_simulateV1, the resulting logs are checked too: price in, 5% to the UBIScheme.
 *
 *   CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat run --build-profile production \
 *     scripts/checks/check-transient-storage.ts
 *
 * Optional: CELO_RPCS (comma-separated, default forno and Ankr), REPORT=<path>. Exits non-zero on failure.
 */
import hre, { network } from "hardhat";
import { writeFileSync } from "node:fs";
import {
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";

const PROXY: Address = "0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6";
const G_DOLLAR: Address = "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A";
const UBI_SCHEME: Address = "0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1";
const IMPL_SLOT: Hex = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
// A real player with G$ and an existing unlimited approval to the game: the current owner wallet.
const BUYER: Address = "0xcb6f72152DB12546b21ef0dD5F614Ca532531838";

// PUSH1 0x2a PUSH1 0 TSTORE  PUSH1 0 TLOAD  PUSH1 0 MSTORE  PUSH1 0x20 PUSH1 0 RETURN → returns 42
const TSTORE_TLOAD_PROBE: Hex = "0x602a60005d60005c60005260206000f3";
const UNDEFINED_OPCODE: Hex = "0x0c";

const RPCS = (process.env.CELO_RPCS ?? "https://forno.celo.org,https://rpc.ankr.com/celo").split(",").map((s) => s.trim()).filter(Boolean);
const FORK_URL = process.env.CELO_FORK_URL;
if (!FORK_URL) throw new Error("Set CELO_FORK_URL to an archive RPC, e.g. https://rpc.ankr.com/celo");

type Check = { part: string; name: string; pass: boolean; detail: string };
const checks: Check[] = [];
function check(part: string, name: string, pass: boolean, detail = "") {
  checks.push({ part, name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  [${part}] ${name}${detail ? ` (${detail})` : ""}`);
}
type RpcResponse = { result?: any; error?: { code: number; message: string } };
async function rpc(url: string, method: string, params: unknown[]): Promise<RpcResponse> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return (await res.json()) as RpcResponse;
}
const host = (u: string) => new URL(u).host;

// ─── 1. Celo's nodes: raw TSTORE/TLOAD ──────────────────────────────────────

const heads: Record<string, string> = {};
for (const url of RPCS) {
  const head = await rpc(url, "eth_blockNumber", []);
  heads[host(url)] = BigInt(head.result).toString();
  const probe = await rpc(url, "eth_call", [{ data: TSTORE_TLOAD_PROBE }, "latest"]);
  check("1", `${host(url)}: TSTORE then TLOAD returns the stored value`, !probe.error && BigInt(probe.result ?? 0) === 42n, probe.error ? probe.error.message : `returned ${BigInt(probe.result)} at block ${heads[host(url)]}`);
  const control = await rpc(url, "eth_call", [{ data: UNDEFINED_OPCODE }, "latest"]);
  check("1", `${host(url)}: control, an undefined opcode is rejected`, !!control.error, control.error?.message ?? `unexpectedly returned ${control.result}`);
}

// ─── 2. Fork: transient semantics in real (fork) transactions ───────────────

const forkBlock = await createPublicClient({ transport: http(FORK_URL) }).getBlockNumber();
const { viem } = await network.create({ network: "hardhatOp", override: { chainId: 42220, forking: { url: FORK_URL, blockNumber: Number(forkBlock) } } });
const pc = await viem.getPublicClient();
console.log(`\nFork of Celo mainnet at block ${forkBlock} (${host(FORK_URL)})`);
const probe = await viem.deployContract("TransientStorageProbe");
check("2", "TransientStorageProbe deploys on the fork", !!(await pc.getCode({ address: probe.address })), probe.address);
check("2", "roundTrip: a stored value reads back in the same call", (await probe.simulate.roundTrip([7n, 1234n])).result === 1234n);
const tx = await probe.write.storeThenReadNested([7n, 5678n]);
const rc = await pc.waitForTransactionReceipt({ hash: tx });
check("2", "within one transaction, a nested call sees the value", rc.status === "success" && (await probe.read.lastSeen()) === 5678n, `lastSeen ${await probe.read.lastSeen()}`);
check("2", "in the next transaction the slot is empty again (transient, not persistent)", (await probe.read.read([7n])) === 0n);

// ─── 3. Celo's nodes: the new implementation's purchase path ────────────────

const { contract: impl, deploymentTransaction } = await viem.sendDeploymentTransaction("Game2048", [UBI_SCHEME]);
await pc.waitForTransactionReceipt({ hash: deploymentTransaction.hash });
const implAddress = getAddress(impl.address);
const implCode = (await pc.getCode({ address: implAddress }))!;
const artifact = await hre.artifacts.readArtifact("Game2048");
const runtime = artifact.deployedBytecode.slice(2);
// TSTORE (0x5d) and TLOAD (0x5c) as instructions, not inside PUSH data.
const opcodes = (code: string) => {
  const found = { tstore: 0, tload: 0 };
  for (let i = 0; i < code.length; i += 2) {
    const op = parseInt(code.slice(i, i + 2), 16);
    if (op === 0x5d) found.tstore++;
    if (op === 0x5c) found.tload++;
    if (op >= 0x60 && op <= 0x7f) i += (op - 0x5f) * 2; // skip PUSH1..PUSH32 data
  }
  return found;
};
const ops = opcodes(runtime);
check("3", "the new implementation's code uses TSTORE and TLOAD (its nonReentrant guard)", ops.tstore > 0 && ops.tload > 0, `${ops.tstore} TSTORE, ${ops.tload} TLOAD instructions`);

const gameAbi = parseAbi([
  "function buyStreakShield()",
  "function shieldPrice() view returns (uint256)",
  "event UbiContribution(address indexed buyer, uint8 indexed item, uint256 itemId, uint256 quantity, uint256 amountPaid, uint256 contribution, address indexed recipient)",
]);
const erc20 = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const call = { from: BUYER, to: PROXY, data: encodeFunctionData({ abi: gameAbi, functionName: "buyStreakShield" }) };
const overrides = {
  [implAddress]: { code: implCode },
  [PROXY]: { stateDiff: { [IMPL_SLOT]: `0x${implAddress.slice(2).toLowerCase().padStart(64, "0")}` } },
};
const results: Record<string, unknown> = {};
for (const url of RPCS) {
  const price = await createPublicClient({ transport: http(url) }).readContract({ address: PROXY, abi: gameAbi, functionName: "shieldPrice" });
  const viaCall = await rpc(url, "eth_call", [call, "latest", overrides]);
  check("3", `${host(url)}: buyStreakShield through the live proxy, running the new code, succeeds (read-only eth_call)`, !viaCall.error && viaCall.result === "0x", viaCall.error?.message ?? "no revert");
  const sim = await rpc(url, "eth_simulateV1", [{ blockStateCalls: [{ stateOverrides: overrides, calls: [call] }] }, "latest"]);
  if (sim.error) {
    console.log(`      ${host(url)}: eth_simulateV1 not offered (${sim.error.message}); logs not checked here`);
    continue;
  }
  const c = sim.result[0].calls[0];
  const logs = (c.logs ?? []) as { address: Address; topics: [Hex, ...Hex[]]; data: Hex }[];
  const transfers = logs.filter((l) => getAddress(l.address) === G_DOLLAR).flatMap((l) => {
    try { return [decodeEventLog({ abi: erc20, data: l.data, topics: l.topics }).args]; } catch { return []; }
  });
  const ubi = logs.filter((l) => getAddress(l.address) === PROXY).flatMap((l) => {
    try { return [decodeEventLog({ abi: gameAbi, data: l.data, topics: l.topics }).args]; } catch { return []; }
  });
  const fromBuyer = transfers.find((t) => getAddress(t.from) === BUYER && getAddress(t.to) === PROXY);
  const toUbi = transfers.find((t) => getAddress(t.from) === PROXY && getAddress(t.to) === UBI_SCHEME);
  const expected = (price * 500n) / 10_000n;
  check(
    "3",
    `${host(url)}: simulated on Celo's node, the buyer pays the price and exactly 5% goes to the UBIScheme`,
    c.status === "0x1" && fromBuyer?.value === price && toUbi?.value === expected && ubi.length === 1 && ubi[0].contribution === expected && getAddress(ubi[0].recipient) === UBI_SCHEME,
    `price ${price}, to UBIScheme ${toUbi?.value}, expected ${expected}, gas ${BigInt(c.gasUsed)}`,
  );
  results[host(url)] = { status: c.status, gasUsed: c.gasUsed, transfers, ubi };
}

const failed = checks.filter((c) => !c.pass);
if (process.env.REPORT) {
  writeFileSync(process.env.REPORT, JSON.stringify({ heads, forkBlock, implAddress, opcodes: ops, checks, results }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
}
console.log(`\n${failed.length === 0 ? "TRANSIENT STORAGE CHECK PASSED" : "TRANSIENT STORAGE CHECK FAILED"}: ${checks.length - failed.length} of ${checks.length}. Nothing was sent to mainnet.`);
if (failed.length) process.exitCode = 1;
