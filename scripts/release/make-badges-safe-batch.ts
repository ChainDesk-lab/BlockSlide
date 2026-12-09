/**
 * Writes a Safe Transaction Builder file (JSON) for one owner action on BlockSlideBadges, after read-only
 * checks. It signs and sends nothing; the Safe signers import the file in Safe{Wallet} → Apps → Transaction
 * Builder (drag and drop), check it, and sign.
 *
 *   ACTION=set-race-root BADGES=0x… RACE=<id> npx hardhat run --build-profile production scripts/release/make-badges-safe-batch.ts
 *   ACTION=close-race    BADGES=0x… RACE=<id> npx hardhat run --build-profile production scripts/release/make-badges-safe-batch.ts
 *   ACTION=set-ubi-root  BADGES=0x…          npx hardhat run --build-profile production scripts/release/make-badges-safe-batch.ts
 *   ACTION=close-ubi     BADGES=0x…          npx hardhat run --build-profile production scripts/release/make-badges-safe-batch.ts
 *
 *   set-race-root  setRaceRoot(RACE, root of frontend/public/badges/races/<RACE>.json): opens that race's claims.
 *                  Refused unless BADGES is the reviewed build owned by the Safe and the file is self-consistent.
 *   close-race     setRaceRoot(RACE, 0x0): no more claims for that race. Badges already claimed stay.
 *   set-ubi-root   setUbiContributorRoot(root of frontend/public/badges/lists/ubi-contributors.json): opens or
 *                  extends First UBI contribution claims. Same refusals as set-race-root.
 *   close-ubi      setUbiContributorRoot(0x0): no more UBI contributor claims. Badges already claimed stay.
 *
 * Optional: RPC (default https://forno.celo.org), OUT (default release/safe), NONCE (default: the Safe's
 * current nonce). Prints the calldata and the Safe transaction hash at that nonce, for the signers to compare.
 */
import hre from "hardhat";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, getAddress, http, zeroHash, type Hex } from "viem";
import { CHAIN_ID, SAFE, printChecks, safeAbi, safeTxHash, txBuilderBatch, type SafeCall } from "./ubiGoLive.js";
import { badgesAbi, checkBadgesDeployment, readRaceFile, readUbiFile, setRaceRootCalldata, setUbiRootCalldata } from "./badgesGoLive.js";

const ACTION = process.env.ACTION ?? "";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const OUT = process.env.OUT ?? "release/safe";
const pc = createPublicClient({ transport: http(RPC, { timeout: 30_000 }) });

if ((await pc.getChainId()) !== CHAIN_ID) throw new Error(`RPC ${RPC} is not Celo mainnet (${CHAIN_ID})`);
if (!process.env.BADGES) throw new Error("Set BADGES to the deployed BlockSlideBadges address");
const badges = getAddress(process.env.BADGES);
const isRace = ACTION === "set-race-root" || ACTION === "close-race";
const raceId = Number(process.env.RACE);
if (isRace && (!Number.isInteger(raceId) || raceId < 1 || raceId > 0xffff_ffff)) throw new Error("Set RACE to the race id (1 or more)");

const artifact = await hre.artifacts.readArtifact("BlockSlideBadges");
if (!printChecks(`BlockSlideBadges ${badges} (read from ${new URL(RPC).host})`, await checkBadgesDeployment(pc, badges, artifact))) {
  console.error("\nNot writing the file: the badges contract is not the reviewed build owned by the Safe.");
  process.exit(1);
}

const current = isRace
  ? await pc.readContract({ address: badges, abi: badgesAbi, functionName: "raceRoot", args: [raceId] })
  : await pc.readContract({ address: badges, abi: badgesAbi, functionName: "ubiContributorRoot" });
let root: Hex;
let call: SafeCall;
if (ACTION === "set-race-root") {
  const file = readRaceFile(raceId);
  root = file.root;
  if (current === root) throw new Error(`raceRoot(${raceId}) is already ${root}: nothing to do`);
  const wallets = Object.keys(file.proofs);
  call = {
    to: badges, value: 0n, data: setRaceRootCalldata(raceId, root),
    name: `BlockSlide badges: open race ${raceId} (${file.title}) top-10 claims`,
    description: `setRaceRoot(${raceId}, ${root}) on BlockSlideBadges ${badges}: the ${wallets.length} wallets in frontend/public/badges/races/${raceId}.json can claim badge ${file.badgeId}. ${current === zeroHash ? "First root for this race." : `Replaces root ${current}.`} Value 0.`,
  };
  console.log(`\nRace ${raceId} (${file.title}): ${wallets.length} wallets\n  ${wallets.join("\n  ")}`);
} else if (ACTION === "close-race") {
  root = zeroHash;
  if (current === zeroHash) throw new Error(`raceRoot(${raceId}) is already 0: the race is closed`);
  call = {
    to: badges, value: 0n, data: setRaceRootCalldata(raceId, zeroHash),
    name: `BlockSlide badges: close race ${raceId} claims`,
    description: `setRaceRoot(${raceId}, 0x0) on BlockSlideBadges ${badges}: no further claims for that race. Badges already claimed stay. Value 0.`,
  };
} else if (ACTION === "set-ubi-root") {
  const file = readUbiFile();
  root = file.root;
  if (current === root) throw new Error(`ubiContributorRoot() is already ${root}: nothing to do`);
  const wallets = Object.keys(file.proofs);
  call = {
    to: badges, value: 0n, data: setUbiRootCalldata(root),
    name: "BlockSlide badges: open First UBI contribution claims",
    description: `setUbiContributorRoot(${root}) on BlockSlideBadges ${badges}: the ${wallets.length} wallets in frontend/public/badges/lists/ubi-contributors.json (contributions through block ${file.listedThroughBlock ?? "?"}) can claim badge 8. ${current === zeroHash ? "First contributor list." : `Replaces root ${current}; wallets that already claimed keep their badge.`} Value 0.`,
  };
  console.log(`\nUBI contributors: ${wallets.length} wallets\n  ${wallets.join("\n  ")}`);
} else if (ACTION === "close-ubi") {
  root = zeroHash;
  if (current === zeroHash) throw new Error("ubiContributorRoot() is already 0: claims are closed");
  call = {
    to: badges, value: 0n, data: setUbiRootCalldata(zeroHash),
    name: "BlockSlide badges: close First UBI contribution claims",
    description: `setUbiContributorRoot(0x0) on BlockSlideBadges ${badges}: no further UBI contributor claims. Badges already claimed stay. Value 0.`,
  };
} else {
  throw new Error("Set ACTION to set-race-root, close-race, set-ubi-root or close-ubi");
}

const nonce = process.env.NONCE ? BigInt(process.env.NONCE) : await pc.readContract({ address: SAFE, abi: safeAbi, functionName: "nonce" });
const file = join(OUT, isRace ? `badges-${ACTION}-${raceId}.json` : `badges-${ACTION}.json`);
mkdirSync(OUT, { recursive: true });
writeFileSync(file, `${JSON.stringify(txBuilderBatch(call), null, 2)}\n`);
console.log(`\nWrote ${file}`);
console.log(`  to       ${call.to}`);
console.log(`  value    0`);
console.log(`  data     ${call.data}`);
console.log(`  root     ${root}`);
console.log(`  Safe transaction hash at nonce ${nonce}: ${safeTxHash(call, nonce)}`);
console.log("Signers: the hash in Safe{Wallet} must equal this one before signing.");
