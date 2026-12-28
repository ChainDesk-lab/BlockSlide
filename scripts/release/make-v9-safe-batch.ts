/**
 * Writes a Safe Transaction Builder file (JSON) for one owner action of the V9 release (Undo consumeUndo fix +
 * XP to G$ conversion). It sends and signs nothing: the Safe signers import the file in Safe{Wallet} → Apps →
 * Transaction Builder, check it, and sign.
 *
 *   ACTION=upgrade IMPL=<deployed V9 implementation> npx hardhat run --build-profile production scripts/release/make-v9-safe-batch.ts
 *   ACTION=params            setConversionParams(approved trial values)
 *   ACTION=stop              cap 0: stops new conversions at once (claims still work)
 *   ACTION=pool-off          pool 0: no new weeks open
 *   ACTION=rollback-upgrade  upgradeToAndCall(V8 0x7a28…0c84, 0x): back to the implementation live before V9
 *
 * The upgrade is refused unless IMPL is this build (bytecode equal, metadata and immutables excluded), its
 * ubiRecipient is GoodDollar's UBIScheme, and it reports IMPLEMENTATION_VERSION 9. The proxy must still run V8.
 *
 * Read-only against Celo (RPC, default https://forno.celo.org). Optional: OUT (default release/safe), NONCE.
 * Prints the calldata and the Safe transaction hash at the nonce, for the signers to compare on their screens.
 */
import hre from "hardhat";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, encodeFunctionData, getAddress, http, keccak256, parseAbi, parseEther, type Address, type Hex } from "viem";
import {
  CHAIN_ID, PROXY, SAFE, UBI_SCHEME, type Check, type SafeCall, printChecks, safeAbi, safeTxHash, txBuilderBatch, upgradeCalldata,
} from "./ubiGoLive.js";

/** The implementation live now (V8, master 6e437412). The rollback target and the base of the V9 storage check. */
export const V8_IMPL: Address = "0x7a28DA31DedC9e3590E644a34BD7935Ed7a50c84";
/** Conversion settings for the trial (set by the team, 28 Dec 2026): 10,000 G$ a week, 0.2 G$ per XP ceiling, 1,000 XP minimum per conversion, 10,000 XP cap per person per week. */
export const TRIAL = { pool: parseEther("10000"), ceiling: 200_000_000_000_000_000n, minXp: 1_000n, capXp: 10_000n } as const;

const setParamsAbi = parseAbi([
  "function setConversionParams(uint256 pool, uint256 ceiling, uint256 minXp, uint256 capXp)",
  "function conversionParams() view returns (uint256 pool, uint256 ceiling, uint256 minXp, uint256 capXp)",
  "function ubiRecipient() view returns (address)",
  "function IMPLEMENTATION_VERSION() view returns (uint256)",
  "function owner() view returns (address)",
]);

const ACTION = process.env.ACTION ?? "";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const OUT = process.env.OUT ?? "release/safe";
const pc = createPublicClient({ transport: http(RPC, { timeout: 30_000 }) });
if ((await pc.getChainId()) !== CHAIN_ID) throw new Error(`RPC ${RPC} is not Celo mainnet (${CHAIN_ID})`);

const slotImpl = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const liveImpl = getAddress(`0x${(await pc.getStorageAt({ address: PROXY, slot: slotImpl })).slice(-40)}`) as Address;
const liveOwner = await pc.readContract({ address: PROXY, abi: setParamsAbi, functionName: "owner" });
if (liveOwner.toLowerCase() !== SAFE.toLowerCase()) throw new Error(`the proxy owner is ${liveOwner}, not the Safe`);

let call: SafeCall;
let file: string;
const checks: Check[] = [];
const add = (name: string, pass: boolean, detail = "") => checks.push({ name, pass, detail });

if (ACTION === "upgrade") {
  if (!process.env.IMPL) throw new Error("Set IMPL to the deployed V9 implementation");
  const impl = getAddress(process.env.IMPL) as Address;
  add("the proxy still runs V8 (the upgrade is for this version)", liveImpl.toLowerCase() === V8_IMPL.toLowerCase(), liveImpl);

  const artifact = await hre.artifacts.readArtifact("Game2048") as unknown as { deployedBytecode: Hex; immutableReferences?: Record<string, { start: number; length: number }[]> };
  const code = (await pc.getCode({ address: impl })) ?? "0x";
  const strip = (h: string) => { const hex = h.slice(2).toLowerCase(); const n = parseInt(hex.slice(-4), 16); return hex.slice(0, hex.length - (n + 1) * 2); };
  const a = strip(artifact.deployedBytecode), b = strip(code);
  const masked = new Set<number>();
  for (const { start, length } of Object.values(artifact.immutableReferences ?? {}).flat()) for (let i = start; i < start + length; i++) masked.add(i);
  let diffs = 0;
  if (a.length === b.length) for (let i = 0; i < a.length / 2; i++) if (a.slice(i * 2, i * 2 + 2) !== b.slice(i * 2, i * 2 + 2) && !masked.has(i)) diffs++;
  add("the implementation's runtime code is this build (metadata and immutables excluded)", a.length === b.length && diffs === 0,
    a.length === b.length ? `${diffs} differing bytes, ${b.length / 2} code bytes` : `code ${b.length / 2} bytes, this build ${a.length / 2}`);
  add("keccak of the runtime code (for the record)", true, keccak256(code));

  const ubi = await pc.readContract({ address: impl, abi: setParamsAbi, functionName: "ubiRecipient" });
  add("ubiRecipient() = GoodDollar UBIScheme", getAddress(ubi) === UBI_SCHEME, ubi);
  const ver = await pc.readContract({ address: impl, abi: setParamsAbi, functionName: "IMPLEMENTATION_VERSION" });
  add("IMPLEMENTATION_VERSION() = 9", ver === 9n, String(ver));
  // The upgrade leaves conversion off: all four settings are zero until the parameters batch runs.
  // A build without conversionParams() (or any revert) fails this check instead of stopping the script.
  const params = await pc.readContract({ address: impl, abi: setParamsAbi, functionName: "conversionParams" }).catch(() => null);
  const [pool, ceiling, minXp, capXp] = params ?? [-1n, -1n, -1n, -1n];
  add("conversion is off after the upgrade (pool, ceiling, minimum and cap all 0)", params !== null && pool === 0n && ceiling === 0n && minXp === 0n && capXp === 0n, params ? `pool ${pool}, cap ${capXp}` : "conversionParams() reverted");
  const passed = printChecks(`Implementation ${impl} (read from ${new URL(RPC).host})`, checks);
  if (!passed) { console.error("\nNot writing the upgrade file: the implementation is not this build."); process.exit(1); }
  call = {
    to: PROXY, value: 0n, data: upgradeCalldata(impl),
    name: "BlockSlide: upgrade Game2048 to V9 (Undo consumeUndo fix, XP to G$ conversion, conversion off)",
    description: `upgradeToAndCall(${impl}, 0x) on the Game2048 proxy ${PROXY}. No initializer. Conversion stays off until the parameters batch. Value 0.`,
  };
  file = `v9-upgrade-${impl}.json`;
} else if (ACTION === "params" || ACTION === "stop" || ACTION === "pool-off") {
  const pool = ACTION === "pool-off" ? 0n : TRIAL.pool;
  const cap = ACTION === "stop" ? 0n : TRIAL.capXp;
  // Parameters only make sense on V9: EXPECT_IMPL is the V9 implementation the Safe upgraded to.
  if (!process.env.EXPECT_IMPL || liveImpl.toLowerCase() !== getAddress(process.env.EXPECT_IMPL).toLowerCase()) {
    throw new Error(`the proxy runs ${liveImpl}; upgrade first, then set EXPECT_IMPL to the V9 implementation`);
  }
  const data = encodeFunctionData({ abi: setParamsAbi, functionName: "setConversionParams", args: [pool, TRIAL.ceiling, TRIAL.minXp, cap] });
  call = {
    to: PROXY, value: 0n, data,
    name: `BlockSlide: conversion parameters (${ACTION})`,
    description: `setConversionParams(pool ${pool} wei, ceiling ${TRIAL.ceiling} wei per XP, minimum ${TRIAL.minXp} XP, cap ${cap} XP) on ${PROXY}. Value 0.`,
  };
  file = `v9-${ACTION}.json`;
} else if (ACTION === "rollback-upgrade") {
  call = {
    to: PROXY, value: 0n, data: upgradeCalldata(V8_IMPL),
    name: "BlockSlide ROLLBACK: Game2048 back to V8",
    description: `upgradeToAndCall(${V8_IMPL}, 0x) on ${PROXY}: the implementation live before V9. Value 0. Only for a bug in V9; first set the cap to 0 if conversions have started (see the runbook).`,
  };
  file = "v9-rollback-upgrade-to-V8.json";
} else {
  throw new Error("Set ACTION=upgrade | params | stop | pool-off | rollback-upgrade");
}

const nonce = process.env.NONCE ? BigInt(process.env.NONCE) : await pc.readContract({ address: SAFE, abi: safeAbi, functionName: "nonce" });
const batch = txBuilderBatch(call);
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, file), JSON.stringify(batch, null, 2) + "\n");
console.log(`\nWrote ${join(OUT, file)}`);
console.log(`  to: ${call.to}\n  data: ${call.data}\n  Safe nonce ${nonce}, Safe transaction hash ${safeTxHash(call, nonce)}`);
console.log("  Nothing was signed or sent. The signers import the file in Safe{Wallet} → Apps → Transaction Builder.");
