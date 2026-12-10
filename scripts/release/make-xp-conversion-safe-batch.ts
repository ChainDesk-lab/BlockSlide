/**
 * Writes a Safe Transaction Builder file (JSON) for one owner action of the XP conversion go-live, after
 * read-only checks against the chain. It signs and sends nothing; the Safe signers import the file in
 * Safe{Wallet} → Apps → Transaction Builder (drag and drop), check it, and sign.
 *
 *   ACTION=upgrade IMPL=<deployed implementation> npx hardhat run --build-profile production scripts/release/make-xp-conversion-safe-batch.ts
 *   ACTION=set-params        npx hardhat run --build-profile production scripts/release/make-xp-conversion-safe-batch.ts
 *   ACTION=stop              npx hardhat run --build-profile production scripts/release/make-xp-conversion-safe-batch.ts
 *   ACTION=pool-off          npx hardhat run --build-profile production scripts/release/make-xp-conversion-safe-batch.ts
 *   ACTION=rollback-upgrade  npx hardhat run --build-profile production scripts/release/make-xp-conversion-safe-batch.ts
 *
 *   upgrade           upgradeToAndCall(IMPL, 0x). Refused unless IMPL is exactly the reviewed build paying the UBIScheme.
 *   set-params        setConversionParams(10,000 G$, 0.04 G$/XP, 1,000 XP, 50,000 XP): the values approved on
 *                     10 Dec 2026. Refused unless the proxy runs the conversion code and the free treasury covers
 *                     the 4-week trial. Other values only with all of POOL_G, CEILING_G, MIN_XP and CAP_XP set.
 *   stop              setConversionParams(current pool, ceiling, minimum, cap 0): stops conversions at once
 *                     (emergency). Claims keep working.
 *   pool-off          setConversionParams(pool 0, current ceiling, minimum, cap): no new week opens; an open
 *                     week runs to its end. The end of the trial.
 *   rollback-upgrade  upgradeToAndCall(0xE636…16Bd, 0x): back to the UBI v3 implementation live before.
 *
 * Optional: RPC (default https://forno.celo.org), OUT (default release/safe), NONCE (default: the Safe's
 * current nonce). Prints the calldata and the Safe transaction hash at that nonce, checked against the Safe's
 * own getTransactionHash, for the signers to compare on their screens.
 */
import hre from "hardhat";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, getAddress, http, parseEther, type Address } from "viem";
import {
  APPROVED, CHAIN_ID, PREVIOUS_IMPL, PROXY, SAFE, TRIAL_WEEKS, checkXpImplementation, conversionState, g$, printChecks,
  safeAbi, safeTxHash, setParamsCalldata, txBuilderBatch, upgradeCalldata, xpGameAbi, type SafeCall,
} from "./xpConversionGoLive.js";

const ACTION = process.env.ACTION ?? "";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const OUT = process.env.OUT ?? "release/safe";
const pc = createPublicClient({ transport: http(RPC, { timeout: 30_000 }) });

const chainId = await pc.getChainId();
if (chainId !== CHAIN_ID) throw new Error(`RPC ${RPC} is chain ${chainId}, not Celo mainnet (${CHAIN_ID})`);

async function requireConversionCode() {
  let live = false;
  try { live = await pc.readContract({ address: PROXY, abi: xpGameAbi, functionName: "supportsXpConversion" }); } catch { /* old code */ }
  if (!live) throw new Error("The proxy doesn't run the conversion code yet (supportsXpConversion() missing): do the upgrade first");
}

let call: SafeCall;
let file: string;
if (ACTION === "upgrade") {
  if (!process.env.IMPL) throw new Error("Set IMPL to the deployed implementation address");
  const impl = getAddress(process.env.IMPL) as Address;
  const artifact = await hre.artifacts.readArtifact("Game2048");
  if (!printChecks(`Implementation ${impl} (read from ${new URL(RPC).host})`, await checkXpImplementation(pc, impl, artifact))) {
    console.error("\nNot writing the upgrade file: the implementation is not the reviewed build.");
    process.exit(1);
  }
  call = {
    to: PROXY, value: 0n, data: upgradeCalldata(impl),
    name: "BlockSlide: upgrade Game2048 to XP to G$ conversion + consumeUndo fix",
    description: `upgradeToAndCall(${impl}, 0x) on the Game2048 proxy ${PROXY}. Adds spendable XP and the weekly G$ pool (off until the Safe sets it) and makes consumeUndo player-only. Value 0.`,
  };
  file = `xp-upgrade-to-${impl}.json`;
} else if (ACTION === "set-params") {
  await requireConversionCode();
  const custom = ["POOL_G", "CEILING_G", "MIN_XP", "CAP_XP"].filter((k) => process.env[k] !== undefined);
  if (custom.length !== 0 && custom.length !== 4) throw new Error("Set all of POOL_G, CEILING_G, MIN_XP and CAP_XP, or none (the approved values)");
  const p = custom.length === 4
    ? { weeklyPool: parseEther(process.env.POOL_G!), maxRatePerXp: parseEther(process.env.CEILING_G!), minConversionXp: BigInt(process.env.MIN_XP!), weeklyCapXp: BigInt(process.env.CAP_XP!) }
    : APPROVED;
  const s = await conversionState(pc);
  const trial = p.weeklyPool * TRIAL_WEEKS;
  console.log(`Free treasury ${g$(s.free)} (balance ${g$(s.balance)}, reserved ${g$(s.reserved)}); ${TRIAL_WEEKS} weeks of this pool = ${g$(trial)}`);
  if (s.free < trial) throw new Error(`The free treasury (${g$(s.free)}) doesn't cover ${TRIAL_WEEKS} weeks of the pool (${g$(trial)}): fund it first`);
  call = {
    to: PROXY, value: 0n, data: setParamsCalldata(p),
    name: custom.length ? "BlockSlide: set XP conversion parameters (custom)" : "BlockSlide: turn on XP conversion (approved trial values)",
    description: `setConversionParams(${p.weeklyPool}, ${p.maxRatePerXp}, ${p.minConversionXp}, ${p.weeklyCapXp}) on ${PROXY}: weekly pool ${g$(p.weeklyPool)}, at most ${g$(p.maxRatePerXp)} per XP, minimum ${p.minConversionXp} XP, cap ${p.weeklyCapXp} XP per person per week. Value 0.`,
  };
  file = custom.length ? "xp-set-params-custom.json" : "xp-set-params-approved.json";
} else if (ACTION === "stop" || ACTION === "pool-off") {
  await requireConversionCode();
  const s = await conversionState(pc);
  const p = ACTION === "stop"
    ? { weeklyPool: s.weeklyPool, maxRatePerXp: s.maxRatePerXp, minConversionXp: s.minConversionXp, weeklyCapXp: 0n }
    : { weeklyPool: 0n, maxRatePerXp: s.maxRatePerXp, minConversionXp: s.minConversionXp, weeklyCapXp: s.weeklyCapXp };
  if (p.maxRatePerXp === 0n || p.minConversionXp === 0n) throw new Error("Conversion was never turned on: nothing to stop");
  call = {
    to: PROXY, value: 0n, data: setParamsCalldata(p),
    name: ACTION === "stop" ? "BlockSlide EMERGENCY: stop XP conversions (cap 0)" : "BlockSlide: end the XP conversion pool (pool 0)",
    description: ACTION === "stop"
      ? `setConversionParams(${p.weeklyPool}, ${p.maxRatePerXp}, ${p.minConversionXp}, 0) on ${PROXY}: no conversion succeeds from the next block. Claims keep working. Value 0.`
      : `setConversionParams(0, ${p.maxRatePerXp}, ${p.minConversionXp}, ${p.weeklyCapXp}) on ${PROXY}: no new week opens; a week already open runs to its end and pays. Value 0.`,
  };
  file = `xp-${ACTION}.json`;
} else if (ACTION === "rollback-upgrade") {
  call = {
    to: PROXY, value: 0n, data: upgradeCalldata(PREVIOUS_IMPL),
    name: "BlockSlide ROLLBACK: Game2048 back to the UBI v3 implementation",
    description: `upgradeToAndCall(${PREVIOUS_IMPL}, 0x) on the Game2048 proxy ${PROXY}: the implementation live before the XP conversion upgrade. Conversion state stays in storage. Value 0.`,
  };
  file = "xp-rollback-upgrade-to-UBIv3.json";
} else {
  throw new Error("Set ACTION to upgrade, set-params, stop, pool-off or rollback-upgrade");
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
