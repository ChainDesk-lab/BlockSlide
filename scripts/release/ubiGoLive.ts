/**
 * Shared values and checks for the UBI contribution go-live (docs/runbooks/UBI_GO_LIVE_RUNBOOK.md).
 * Used by scripts/release/make-safe-batch.ts, scripts/release/check-go-live.ts and the fork rehearsal
 * scripts/checks/rehearse-ubi-contribution.ts, so the rehearsal runs the same calldata, JSON and checks as
 * the real release. Nothing here signs or sends a transaction.
 */
import {
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";

// ─── Addresses (Celo mainnet) ───────────────────────────────────────────────

export const CHAIN_ID = 42220;
export const PROXY: Address = "0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6"; // Game2048 (ERC1967, UUPS)
export const CURRENT_OWNER: Address = "0xcb6f72152DB12546b21ef0dD5F614Ca532531838"; // owner() today
export const SAFE: Address = "0x53C12c3F238F41a57282579aC659A1741375C773"; // team Safe (SafeL2 1.5.0, 2 of 3)
export const V6_IMPL: Address = "0x03225350AD18e2D6Aa5eA2ce421fC596357c2249"; // live implementation (V6), the rollback target
export const G_DOLLAR: Address = "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A";
export const IDENTITY: Address = "0xC361A6E67822a0EDc17D899227dd9FC50BD62F42"; // GoodDollar IdentityV2, game.identity()
export const UBI_SCHEME: Address = "0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1"; // NameService "UBISCHEME"
export const IMPL_SLOT: Hex = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
export const UBI_BPS = 500n;

/** The reviewed production build (PR #87 REVIEWED_BUILD; solc 0.8.28, optimizer on, 200 runs). */
export const REVIEWED_BUILD = {
  creationKeccak: "0x963e1671f0ce778cd6803a6a9128957279db3e0b0c2b384d0964ce937491d5c4" as Hex,
  runtimeKeccakImmutablesZeroed: "0x42be5f6fb73794f7c81caf1210933a49edb36dc48be2324197415a18d4074bd3" as Hex,
  runtimeBytes: 15_425,
};

// ─── ABIs ───────────────────────────────────────────────────────────────────

export const gameAbi = parseAbi([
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
  "event Upgraded(address indexed implementation)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  "event UbiContribution(address indexed buyer, uint8 indexed item, uint256 itemId, uint256 quantity, uint256 amountPaid, uint256 contribution, address indexed recipient)",
]);
export const safeAbi = parseAbi([
  "function VERSION() view returns (string)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function nonce() view returns (uint256)",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
  "function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)",
  "function approveHash(bytes32 hashToApprove)",
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
  "event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)",
  "event ExecutionFailure(bytes32 indexed txHash, uint256 payment)",
]);
export const SAFE_GUARD_SLOT: Hex = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const goodDollarAbi = parseAbi([
  "function nameService() view returns (address)",
  "function getAddress(string name) view returns (address)",
]);

// ─── Calldata ───────────────────────────────────────────────────────────────

export const transferOwnershipCalldata = (newOwner: Address) =>
  encodeFunctionData({ abi: gameAbi, functionName: "transferOwnership", args: [newOwner] });
export const upgradeCalldata = (impl: Address) =>
  encodeFunctionData({ abi: gameAbi, functionName: "upgradeToAndCall", args: [impl, "0x"] });
export const constructorArgument = encodeAbiParameters([{ type: "address" }], [UBI_SCHEME]);

// ─── Safe Transaction Builder files ─────────────────────────────────────────

export interface SafeCall { to: Address; value: bigint; data: Hex; name: string; description: string }
export interface BatchFile {
  version: string;
  chainId: string;
  createdAt: number;
  meta: { name: string; description: string; txBuilderVersion: string; createdFromSafeAddress: string; createdFromOwnerAddress: string; checksum?: string };
  transactions: { to: string; value: string; data: string; contractMethod: null; contractInputsValues: null }[];
}

/**
 * The Transaction Builder's checksum (safe-react-apps apps/tx-builder/src/lib/checksum.ts): keccak256 of
 * a key-sorted serialization with meta.name set to null. A file whose checksum doesn't match still imports,
 * with a "modified since it was generated" warning; a matching one imports without it.
 */
export function batchChecksum(batch: BatchFile): Hex {
  const replacer = (_: string, v: unknown) => (v === undefined ? null : v);
  const ser = (j: unknown): string => {
    if (Array.isArray(j)) return `[${j.map(ser).join(",")}]`;
    if (typeof j === "object" && j !== null) {
      const keys = Object.keys(j).sort();
      let acc = `{${JSON.stringify(keys, replacer)}`;
      for (const k of keys) acc += `${ser((j as Record<string, unknown>)[k])},`;
      return `${acc}}`;
    }
    return `${JSON.stringify(j, replacer)}`;
  };
  const { checksum: _drop, ...meta } = batch.meta;
  return keccak256(toBytes(ser({ ...batch, meta: { ...meta, name: null } })));
}

/**
 * One Safe transaction as a Transaction Builder batch. The call is given as raw `data`, which the builder
 * uses byte for byte (no re-encoding), so what the signers approve is exactly what was rehearsed.
 */
export function txBuilderBatch(call: SafeCall, createdAt = Date.now()): BatchFile {
  const batch: BatchFile = {
    version: "1.0",
    chainId: String(CHAIN_ID),
    createdAt,
    meta: { name: call.name, description: call.description, txBuilderVersion: "1.19.0", createdFromSafeAddress: SAFE, createdFromOwnerAddress: "" },
    transactions: [{ to: call.to, value: call.value.toString(), data: call.data, contractMethod: null, contractInputsValues: null }],
  };
  batch.meta.checksum = batchChecksum(batch);
  return batch;
}

/** The single call in a batch file, checked for the shape this release uses. */
export function callFromBatch(batch: BatchFile): { to: Address; value: bigint; data: Hex } {
  if (batch.chainId !== String(CHAIN_ID)) throw new Error(`batch is for chain ${batch.chainId}, not ${CHAIN_ID}`);
  if (batch.transactions.length !== 1) throw new Error(`expected 1 transaction, found ${batch.transactions.length}`);
  if (batch.meta.checksum !== batchChecksum(batch)) throw new Error("batch checksum doesn't match its content");
  const t = batch.transactions[0];
  return { to: getAddress(t.to), value: BigInt(t.value), data: t.data as Hex };
}

/** The EIP-712 hash the Safe signers sign (SafeTx, Safe ≥ 1.3.0), for a plain CALL with no refund. */
export function safeTxHash(call: { to: Address; value: bigint; data: Hex }, nonce: bigint, safe: Address = SAFE): Hex {
  return hashTypedData({
    domain: { chainId: CHAIN_ID, verifyingContract: safe },
    types: {
      SafeTx: [
        { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" },
        { name: "operation", type: "uint8" }, { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" },
        { name: "gasPrice", type: "uint256" }, { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" },
        { name: "nonce", type: "uint256" },
      ],
    },
    primaryType: "SafeTx",
    message: {
      to: call.to, value: call.value, data: call.data, operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n,
      gasToken: "0x0000000000000000000000000000000000000000", refundReceiver: "0x0000000000000000000000000000000000000000", nonce,
    },
  });
}

// ─── Checks ─────────────────────────────────────────────────────────────────

export type Check = { name: string; pass: boolean; detail: string };
const ok = (name: string, pass: boolean, detail = ""): Check => ({ name, pass, detail });
export const same = (a: string, b: string) => getAddress(a) === getAddress(b);
const pad32 = (a: Address) => a.slice(2).toLowerCase().padStart(64, "0");

export async function implementationAt(pc: PublicClient, blockNumber?: bigint): Promise<Address> {
  const raw = await pc.getStorageAt({ address: PROXY, slot: IMPL_SLOT, blockNumber });
  return getAddress(`0x${raw!.slice(26)}`);
}

/** GoodDollar's own registry: game.identity() → identity.nameService() → nameService.getAddress("UBISCHEME"). */
export async function resolveUbiScheme(pc: PublicClient, blockNumber?: bigint) {
  const identity = await pc.readContract({ address: PROXY, abi: gameAbi, functionName: "identity", blockNumber });
  const nameService = await pc.readContract({ address: identity, abi: goodDollarAbi, functionName: "nameService", blockNumber });
  const ubiScheme = await pc.readContract({ address: nameService, abi: goodDollarAbi, functionName: "getAddress", args: ["UBISCHEME"], blockNumber });
  return { identity, nameService, ubiScheme };
}

/** The local build of Game2048 is the reviewed one. `artifact` is hre.artifacts.readArtifact("Game2048"). */
export function checkLocalBuild(artifact: { bytecode: string; deployedBytecode: string }): Check[] {
  return [
    ok("local build: creation code is the reviewed build", keccak256(artifact.bytecode as Hex) === REVIEWED_BUILD.creationKeccak, keccak256(artifact.bytecode as Hex)),
    ok("local build: runtime code (immutables zeroed) is the reviewed build", keccak256(artifact.deployedBytecode as Hex) === REVIEWED_BUILD.runtimeKeccakImmutablesZeroed, keccak256(artifact.deployedBytecode as Hex)),
  ];
}

/** A deployed implementation is exactly the reviewed build, pays the UBIScheme, and can't be initialized. */
export async function checkImplementation(
  pc: PublicClient,
  impl: Address,
  artifact: { bytecode: string; deployedBytecode: string; immutableReferences?: Record<string, { start: number; length: number }[]> },
): Promise<Check[]> {
  const out = checkLocalBuild(artifact);
  const code = await pc.getCode({ address: impl });
  if (!code || code === "0x") return [...out, ok("implementation has code", false, `no code at ${impl}`)];
  const refs = Object.values(artifact.immutableReferences ?? {}).flat();
  let zeroed = code.slice(2);
  const values = new Set<string>();
  for (const { start, length } of refs) {
    values.add(zeroed.slice(start * 2, (start + length) * 2));
    zeroed = zeroed.slice(0, start * 2) + "00".repeat(length) + zeroed.slice((start + length) * 2);
  }
  out.push(ok(
    "deployed code is the reviewed build; its only immutables are ubiRecipient = UBIScheme and __self = itself",
    `0x${zeroed}` === artifact.deployedBytecode && keccak256(`0x${zeroed}`) === REVIEWED_BUILD.runtimeKeccakImmutablesZeroed &&
      values.size === 2 && values.has(pad32(UBI_SCHEME)) && values.has(pad32(impl)),
    `${(code.length - 2) / 2} bytes`,
  ));
  const read = { address: impl, abi: gameAbi } as const;
  out.push(ok(
    "ubiRecipient() = UBIScheme, UBI_CONTRIBUTION_BPS() = 500, proxiableUUID() = EIP-1967 slot",
    same(await pc.readContract({ ...read, functionName: "ubiRecipient" }), UBI_SCHEME) &&
      (await pc.readContract({ ...read, functionName: "UBI_CONTRIBUTION_BPS" })) === UBI_BPS &&
      (await pc.readContract({ ...read, functionName: "proxiableUUID" })) === IMPL_SLOT,
  ));
  let locked = false;
  try {
    await pc.simulateContract({ ...read, functionName: "initialize", args: [G_DOLLAR, IDENTITY], account: CURRENT_OWNER });
  } catch (e) {
    locked = /InvalidInitialization|0xf92ee8a9/.test(String(e));
  }
  out.push(ok("the implementation's initializers are disabled", locked));
  return out;
}

export const gameEvents = (receipt: TransactionReceipt) =>
  receipt.logs.filter((l) => same(l.address, PROXY)).flatMap((l) => {
    try { return [decodeEventLog({ abi: gameAbi, data: l.data, topics: l.topics })]; } catch { return []; }
  });
export const g$Transfers = (receipt: TransactionReceipt) =>
  receipt.logs.filter((l) => same(l.address, G_DOLLAR)).flatMap((l) => {
    try {
      const ev = decodeEventLog({ abi: erc20Abi, data: l.data, topics: l.topics });
      return ev.eventName === "Transfer" ? [ev.args] : [];
    } catch { return []; }
  });
export const safeEvents = (receipt: TransactionReceipt) =>
  receipt.logs.filter((l) => same(l.address, SAFE)).flatMap((l) => {
    try { return [decodeEventLog({ abi: safeAbi, data: l.data, topics: l.topics })]; } catch { return []; }
  });

/** A purchase after the upgrade: exactly floor(price × 5%) went from the game to GoodDollar's UBIScheme. */
export async function checkPurchase(pc: PublicClient, receipt: TransactionReceipt): Promise<Check[]> {
  const evs = gameEvents(receipt).flatMap((e) => (e.eventName === "UbiContribution" ? [e.args] : []));
  const transfers = g$Transfers(receipt);
  const { ubiScheme } = await resolveUbiScheme(pc, receipt.blockNumber);
  const out = [ok("the purchase succeeded", receipt.status === "success", receipt.transactionHash)];
  out.push(ok("exactly one UbiContribution event", evs.length === 1, `${evs.length}`));
  const ev = evs[0];
  if (!ev) return out;
  const expected = (ev.amountPaid * UBI_BPS) / 10_000n;
  const paid = transfers.filter((t) => same(t.from, ev.buyer) && same(t.to, PROXY));
  const toUbi = transfers.filter((t) => same(t.from, PROXY) && same(t.to, ev.recipient));
  out.push(ok("the buyer paid amountPaid to the game", paid.length === 1 && paid[0].value === ev.amountPaid, `${ev.amountPaid} wei`));
  out.push(ok(
    "contribution = floor(amountPaid × 500 / 10,000), and that exact G$ Transfer went from the game to the recipient",
    ev.contribution === expected && toUbi.length === 1 && toUbi[0].value === expected,
    `contribution ${ev.contribution} wei, expected ${expected}`,
  ));
  out.push(ok(
    "the recipient is GoodDollar's UBIScheme (NameService \"UBISCHEME\" at this block)",
    same(ev.recipient, UBI_SCHEME) && same(ubiScheme, UBI_SCHEME),
    `${ev.recipient}`,
  ));
  return out;
}

export function printChecks(title: string, checks: Check[]): boolean {
  console.log(`\n${title}`);
  for (const c of checks) console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
  const failed = checks.filter((c) => !c.pass).length;
  console.log(failed === 0 ? `ALL ${checks.length} CHECKS PASSED` : `${failed} OF ${checks.length} CHECKS FAILED: STOP`);
  return failed === 0;
}
