/**
 * Writes a Safe Transaction Builder file (JSON) for one owner action of the UBI go-live, after read-only
 * checks against the chain. It signs and sends nothing; the Safe signers import the file in
 * Safe{Wallet} → Apps → Transaction Builder (drag and drop), check it, and sign.
 *
 *   ACTION=upgrade IMPL=<deployed implementation> npx hardhat run --build-profile production scripts/release/make-safe-batch.ts
 *   ACTION=rollback-upgrade      npx hardhat run --build-profile production scripts/release/make-safe-batch.ts
 *   ACTION=rollback-ownership    npx hardhat run --build-profile production scripts/release/make-safe-batch.ts
 *
 *   upgrade             upgradeToAndCall(IMPL, 0x). Refused unless IMPL is exactly the reviewed build paying the UBIScheme.
 *   rollback-upgrade    upgradeToAndCall(V6 0x0322…2249, 0x): back to the implementation live before the upgrade.
 *   rollback-ownership  transferOwnership(0xcb6f…1838): gives ownership back to the previous owner wallet.
 *
 * Optional: RPC (default https://forno.celo.org), OUT (default release/safe), NONCE (default: the Safe's
 * current nonce; set it for a transaction queued after another one, e.g. a rollback after the upgrade).
 * Prints the calldata and the Safe transaction hash at that nonce, for the signers to compare on their screens.
 */
import hre from "hardhat";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, getAddress, http, type Address } from "viem";
import {
  CHAIN_ID, CURRENT_OWNER, PROXY, SAFE, V6_IMPL, checkImplementation, printChecks, safeAbi, safeTxHash,
  transferOwnershipCalldata, txBuilderBatch, upgradeCalldata, type SafeCall,
} from "./ubiGoLive.js";

const ACTION = process.env.ACTION ?? "";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const OUT = process.env.OUT ?? "release/safe";
const pc = createPublicClient({ transport: http(RPC, { timeout: 30_000 }) });

const chainId = await pc.getChainId();
if (chainId !== CHAIN_ID) throw new Error(`RPC ${RPC} is chain ${chainId}, not Celo mainnet (${CHAIN_ID})`);

let call: SafeCall;
let file: string;
if (ACTION === "upgrade") {
  if (!process.env.IMPL) throw new Error("Set IMPL to the deployed implementation address");
  const impl = getAddress(process.env.IMPL) as Address;
  const artifact = await hre.artifacts.readArtifact("Game2048");
  const passed = printChecks(`Implementation ${impl} (read from ${new URL(RPC).host})`, await checkImplementation(pc, impl, artifact));
  if (!passed) {
    console.error("\nNot writing the upgrade file: the implementation is not the reviewed build.");
    process.exit(1);
  }
  call = {
    to: PROXY, value: 0n, data: upgradeCalldata(impl),
    name: "BlockSlide: upgrade Game2048 to the UBI contribution implementation",
    description: `upgradeToAndCall(${impl}, 0x) on the Game2048 proxy ${PROXY}. Sends 5% of every paid Shop purchase to GoodDollar's UBIScheme. Value 0.`,
  };
  file = `upgrade-to-${impl}.json`;
} else if (ACTION === "rollback-upgrade") {
  call = {
    to: PROXY, value: 0n, data: upgradeCalldata(V6_IMPL),
    name: "BlockSlide ROLLBACK: Game2048 back to the V6 implementation",
    description: `upgradeToAndCall(${V6_IMPL}, 0x) on the Game2048 proxy ${PROXY}: the implementation that was live before the UBI upgrade. Value 0.`,
  };
  file = "rollback-upgrade-to-V6.json";
} else if (ACTION === "rollback-ownership") {
  call = {
    to: PROXY, value: 0n, data: transferOwnershipCalldata(CURRENT_OWNER),
    name: "BlockSlide ROLLBACK: give Game2048 ownership back to the previous owner wallet",
    description: `transferOwnership(${CURRENT_OWNER}) on the Game2048 proxy ${PROXY}. Value 0.`,
  };
  file = "rollback-ownership-to-previous-owner.json";
} else {
  throw new Error("Set ACTION to upgrade, rollback-upgrade or rollback-ownership");
}

const batch = txBuilderBatch(call);
mkdirSync(OUT, { recursive: true });
const path = join(OUT, file);
writeFileSync(path, JSON.stringify(batch, null, 2) + "\n");
const safeNonce = await pc.readContract({ address: SAFE, abi: safeAbi, functionName: "nonce" });
const nonce = process.env.NONCE ? BigInt(process.env.NONCE) : safeNonce;
if (nonce < safeNonce) throw new Error(`NONCE ${nonce} is already used: the Safe's next nonce is ${safeNonce}`);
const onChainHash = await pc.readContract({
  address: SAFE, abi: safeAbi, functionName: "getTransactionHash",
  args: [call.to, call.value, call.data, 0, 0n, 0n, 0n, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", nonce],
});
const localHash = safeTxHash(call, nonce);
if (onChainHash !== localHash) throw new Error(`Safe hash mismatch: Safe says ${onChainHash}, computed ${localHash}`);
console.log(`\nWrote ${path}`);
console.log(`  Safe ${SAFE} (Celo), to ${call.to}, value 0, operation CALL`);
console.log(`  data ${call.data}`);
console.log(`  At Safe nonce ${nonce}${nonce === safeNonce ? " (the Safe's next transaction)" : ` (the Safe's next nonce is ${safeNonce})`}, the Safe transaction hash is ${localHash}`);
console.log("  Signers: check the data and the hash on screen before signing. A different nonce gives a different hash.");
