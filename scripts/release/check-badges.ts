/**
 * Read-only checks for each step of the achievement badges go-live (docs/runbooks/BADGES_GO_LIVE_RUNBOOK.md).
 * Nothing is signed or sent. Exits non-zero, printing "STOP", if any check fails.
 *
 *   STEP=metadata                     the live site serves every badge's metadata and PNG image (after this PR is deployed)
 *   STEP=preflight [DEPLOYER=0x…]      before deploying: the reviewed build, the Safe, the game's getters, live metadata, deployer gas
 *   STEP=deploy BADGES=0x… [TX=0x…]    after the deploy: reviewed build, owner = Safe, game = proxy, metadata, eligibility
 *   STEP=race BADGES=0x… RACE=<id> [TX=0x…]   after the Safe's setRaceRoot: root on-chain = published file, every wallet can claim
 *   STEP=ubi BADGES=0x… [TX=0x…]       after the Safe's setUbiContributorRoot: the same for the contributor list
 *
 *   npx hardhat run --build-profile production scripts/release/check-badges.ts   (with the variables above)
 *
 * Optional: RPC (default https://forno.celo.org).
 */
import hre from "hardhat";
import { createPublicClient, decodeEventLog, formatEther, getAddress, http, type Address, type Hex } from "viem";
import { CHAIN_ID, printChecks, safeAbi, same, type Check } from "./ubiGoLive.js";
import {
  METADATA_BASE, PROXY, SAFE, SAMPLE_PLAYERS, badgesAbi, checkBadgesDeployment, checkBadgesLocalBuild, checkRaceOnChain,
  checkMetadataServed, checkUbiOnChain, gameStatsAbi, readRaceFile, readUbiFile,
} from "./badgesGoLive.js";

const STEP = process.env.STEP ?? "";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const pc = createPublicClient({ transport: http(RPC, { timeout: 30_000 }) });
const checks: Check[] = [];
const add = (name: string, pass: boolean, detail = "") => checks.push({ name, pass, detail });
const badges = (): Address => {
  if (!process.env.BADGES) throw new Error("Set BADGES to the deployed BlockSlideBadges address");
  return getAddress(process.env.BADGES);
};
const receipt = async () => (process.env.TX ? pc.getTransactionReceipt({ hash: process.env.TX as Hex }) : undefined);
const badgeEvents = (logs: { address: string; data: Hex; topics: [Hex, ...Hex[]] | [] }[], at: Address) =>
  logs.filter((l) => same(l.address, at)).flatMap((l) => {
    try {
      return [decodeEventLog({ abi: badgesAbi, data: l.data, topics: l.topics })];
    } catch {
      return [];
    }
  });

const chainId = await pc.getChainId();
add(`RPC is Celo mainnet (chain ${CHAIN_ID})`, chainId === CHAIN_ID, `${new URL(RPC).host}, chain ${chainId}`);
const artifact = await hre.artifacts.readArtifact("BlockSlideBadges");

if (STEP === "metadata") {
  checks.push(...(await checkMetadataServed()));
} else if (STEP === "preflight") {
  checks.push(...checkBadgesLocalBuild(artifact));
  const [version, owners, threshold] = await Promise.all([
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "VERSION" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getOwners" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getThreshold" }),
  ]);
  add("the owner-to-be is the team Safe, 2 or more signatures required", threshold >= 2n, `Safe ${version}, ${threshold} of ${owners.length}`);
  for (const p of SAMPLE_PLAYERS) {
    const [tile, streak] = await Promise.all([
      pc.readContract({ address: PROXY, abi: gameStatsAbi, functionName: "bestTile", args: [p.address] }),
      pc.readContract({ address: PROXY, abi: gameStatsAbi, functionName: "streakCount", args: [p.address] }),
    ]);
    add(`Game2048 proxy answers bestTile and streakCount (${p.label})`, true, `bestTile ${tile}, streak ${streak}`);
  }
  checks.push(...(await checkMetadataServed()));
  if (process.env.DEPLOYER) {
    const deployer = getAddress(process.env.DEPLOYER);
    const [balance, gasPrice] = await Promise.all([pc.getBalance({ address: deployer }), pc.getGasPrice()]);
    // The deployment measured 1,973,982 gas on a Celo fork (scripts/checks/rehearse-badges.ts); ask for 1.5× that.
    const need = (1_973_982n * 3n * gasPrice) / 2n;
    add("deployer has CELO for the deployment", balance >= need, `${formatEther(balance)} CELO, needs ~${formatEther(need)}`);
  }
} else if (STEP === "deploy") {
  const at = badges();
  checks.push(...(await checkBadgesDeployment(pc, at, artifact)));
  const rc = await receipt();
  if (rc) {
    const evs = badgeEvents(rc.logs, at);
    add("TX: the deployment succeeded and created exactly this contract", rc.status === "success" && !!rc.contractAddress && same(rc.contractAddress, at), rc.transactionHash);
    add(
      "TX: ownership went straight to the Safe (OwnershipTransferred 0x0 → Safe) and the metadata base is set",
      evs.some((e) => e.eventName === "OwnershipTransferred" && BigInt(e.args.previousOwner) === 0n && same(e.args.newOwner, SAFE)) &&
        evs.some((e) => e.eventName === "MetadataBaseSet" && e.args.base === METADATA_BASE),
    );
    add("TX: the deploying wallet is not the owner", !same(rc.from, SAFE), rc.from);
  }
  const ubiRoot = await pc.readContract({ address: at, abi: badgesAbi, functionName: "ubiContributorRoot" });
  add("no list is open yet: ubiContributorRoot() is 0", BigInt(ubiRoot) === 0n, ubiRoot);
} else if (STEP === "race") {
  const at = badges();
  const raceId = Number(process.env.RACE);
  const file = readRaceFile(raceId);
  add(`published proof file for race ${raceId} is self-consistent`, true, `${Object.keys(file.proofs).length} wallets, root ${file.root}`);
  checks.push(...(await checkRaceOnChain(pc, at, file)));
  checks.push(...(await checkMetadataServed([file.badgeId])).filter((c) => c.name.startsWith(`metadata ${file.badgeId}.json`)));
  const rc = await receipt();
  if (rc) {
    const evs = badgeEvents(rc.logs, at);
    add(
      `TX: the Safe's transaction emitted RaceRootSet(${raceId}, root)`,
      rc.status === "success" && evs.some((e) => e.eventName === "RaceRootSet" && e.args.raceId === raceId && e.args.root === file.root),
      rc.transactionHash,
    );
  }
} else if (STEP === "ubi") {
  const at = badges();
  const file = readUbiFile();
  add("published contributor file is self-consistent", true, `${Object.keys(file.proofs).length} wallets, root ${file.root}, listed through block ${file.listedThroughBlock ?? "?"}`);
  checks.push(...(await checkUbiOnChain(pc, at, file)));
  const rc = await receipt();
  if (rc) {
    const evs = badgeEvents(rc.logs, at);
    add(
      "TX: the Safe's transaction emitted UbiContributorRootSet(root)",
      rc.status === "success" && evs.some((e) => e.eventName === "UbiContributorRootSet" && e.args.root === file.root),
      rc.transactionHash,
    );
  }
} else {
  throw new Error("Set STEP to metadata, preflight, deploy, race or ubi");
}

if (!printChecks(`BlockSlideBadges go-live: STEP=${STEP} (read from ${new URL(RPC).host})`, checks)) process.exit(1);
