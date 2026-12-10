/**
 * Rehearse the achievement badges go-live (docs/runbooks/BADGES_GO_LIVE_RUNBOOK.md) on a FORK of Celo mainnet,
 * against the live Game2048 proxy and the live team Safe:
 *
 *   a. deploy BlockSlideBadges(proxy, Safe, metadata base) with the production build; the go-live deploy
 *      checks pass against it;
 *   b. for each game badge (ids 1–7), every sample wallet the game says qualifies claims it, once, and every
 *      other sample wallet is refused; a claimed badge can't be moved;
 *   c. isEligible matches the game's getters for every sample wallet and badge;
 *   d. the Safe opens a race from a Transaction Builder file: its real signers approve and one executes;
 *      every listed wallet can claim, an unlisted one can't;
 *   e. the Safe closes the race: no more claims, the claimed badge stays; a non-owner can't set roots;
 *   f. First UBI contribution: the contributor list is read from the real UbiContribution events since the
 *      UBI upgrade; the Safe opens it, a contributor claims badge 8, a non-contributor can't;
 *   g. the Safe replaces it with a longer list: the new wallet claims, the earlier badge stays; then closes it.
 *
 * Nothing is broadcast to mainnet. Players and Safe signers are impersonated on the fork; the only fork-only
 * edits are CELO gas top-ups for impersonated accounts (reported).
 *
 *   CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat run --build-profile production scripts/checks/rehearse-badges.ts
 *
 * Optional: FORK_BLOCK=<number>, LOG_CHUNK (eth_getLogs range, default 1000). Exits non-zero if any check fails.
 */
import hre, { network } from "hardhat";
import { createPublicClient, decodeEventLog, getAddress, http, type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { parseAbiItem } from "viem";
import { buildRaceTree, buildUbiTree } from "../badges/badgeTrees.js";
import {
  GAME_BADGES, METADATA_BASE, PROXY, SAFE, SAMPLE_PLAYERS, badgesAbi, checkBadgesDeployment, checkEligibilityMatchesGame,
  checkRaceOnChain, checkUbiOnChain, gameStatsAbi, setRaceRootCalldata, setUbiRootCalldata, type RaceFile, type UbiFile,
} from "../release/badgesGoLive.js";
import { callFromBatch, safeAbi, safeEvents, safeTxHash, txBuilderBatch, type BatchFile, type Check } from "../release/ubiGoLive.js";

const FORK_URL = process.env.CELO_FORK_URL;
if (!FORK_URL) throw new Error("Set CELO_FORK_URL to a Celo RPC (e.g. https://forno.celo.org)");
const forkBlock = process.env.FORK_BLOCK ? BigInt(process.env.FORK_BLOCK) : await createPublicClient({ transport: http(FORK_URL) }).getBlockNumber();
const { viem, networkHelpers } = await network.create({
  network: "hardhatOp",
  override: { chainId: 42220, forking: { url: FORK_URL, blockNumber: Number(forkBlock) } },
});
const pc = (await viem.getPublicClient()) as unknown as PublicClient;
if ((await pc.getChainId()) !== 42220 || ((await pc.getCode({ address: PROXY })) ?? "0x").length <= 2) {
  throw new Error("Not a fork of Celo mainnet");
}
console.log(`Fork of Celo mainnet at block ${forkBlock}, RPC ${new URL(FORK_URL).host}\n`);

const checks: (Check & { step: string })[] = [];
const check = (step: string, name: string, pass: boolean, detail = "") => {
  checks.push({ step, name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${step}. ${name}${detail ? ` (${detail})` : ""}`);
};
const topUps: string[] = [];
async function impersonate(who: Address, label: string) {
  await networkHelpers.impersonateAccount(who);
  const celo = await pc.getBalance({ address: who });
  if (celo < 10n ** 18n) {
    await networkHelpers.setBalance(who, 10n ** 18n);
    topUps.push(`${label} ${who}: had ${celo} wei CELO, set to 1 CELO for gas`);
  }
  return viem.getWalletClient(who);
}
const receipt = (hash: Hex) => pc.waitForTransactionReceipt({ hash });
const badgeEvents = (rc: TransactionReceipt, at: Address) =>
  rc.logs.filter((l) => getAddress(l.address) === at).flatMap((l) => {
    try {
      return [decodeEventLog({ abi: badgesAbi, data: l.data, topics: l.topics })];
    } catch {
      return [];
    }
  });
/** The custom error a call reverts with, or "ok". */
async function outcome(account: Address, functionName: "claim" | "claimRace" | "claimUbiContributor" | "setRaceRoot" | "safeTransferFrom", args: readonly unknown[]) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await pc.simulateContract({ address: badges, abi: badgesAbi, functionName, args, account } as any);
    return "ok";
  } catch (e) {
    const s = String((e as { shortMessage?: string }).shortMessage ?? "") + String(e);
    return s.match(/(AlreadyClaimed|NotEligible|RaceClosed|UbiListClosed|UnknownBadge|Soulbound|OwnableUnauthorizedAccount)/)?.[1] ?? s.slice(0, 120);
  }
}

// ── a. Deploy ──────────────────────────────────────────────────────────────────
const [deployer] = await viem.getWalletClients();
const { contract: deployed, deploymentTransaction } = await viem.sendDeploymentTransaction("BlockSlideBadges", [PROXY, SAFE, METADATA_BASE]);
const badges = getAddress(deployed.address);
const deployRc = await receipt(deploymentTransaction.hash);
check("a", "BlockSlideBadges deploys against the live proxy and Safe", deployRc.status === "success" && getAddress(deployRc.contractAddress!) === badges, `${badges}, gas ${deployRc.gasUsed}`);
const artifact = await hre.artifacts.readArtifact("BlockSlideBadges");
for (const c of await checkBadgesDeployment(pc, badges, artifact)) check("a", `go-live deploy check: ${c.name}`, c.pass, c.detail);
check("a", "the deploying wallet has no owner powers", (await outcome(deployer.account.address, "setRaceRoot", [4, `0x${"11".repeat(32)}`])) === "OwnableUnauthorizedAccount");

// ── b. Real wallets claim the game badges ──────────────────────────────────────
const tilePlayer = SAMPLE_PLAYERS[0].address;
const gas: Record<string, bigint> = {};
for (const badge of GAME_BADGES) {
  let claimed = 0;
  for (const p of SAMPLE_PLAYERS) {
    const [tile, streak] = await Promise.all([
      pc.readContract({ address: PROXY, abi: gameStatsAbi, functionName: "bestTile", args: [p.address] }),
      pc.readContract({ address: PROXY, abi: gameStatsAbi, functionName: "streakCount", args: [p.address] }),
    ]);
    if (!badge.rule(Number(tile), streak)) {
      check("b", `${badge.name} (${badge.id}): ${p.label} is refused`, (await outcome(p.address, "claim", [badge.id])) === "NotEligible");
      continue;
    }
    const w = await impersonate(p.address, p.label);
    const rc = await receipt(await w.writeContract({ address: badges, abi: badgesAbi, functionName: "claim", args: [badge.id] }));
    const ok = rc.status === "success" &&
      badgeEvents(rc, badges).some((e) => e.eventName === "BadgeClaimed" && getAddress(e.args.player) === getAddress(p.address) && e.args.badgeId === badge.id) &&
      (await pc.readContract({ address: badges, abi: badgesAbi, functionName: "balanceOf", args: [p.address, badge.id] })) === 1n;
    check("b", `${badge.name} (${badge.id}): ${p.label} claims it`, ok, `gas ${rc.gasUsed}`);
    check("b", `${badge.name} (${badge.id}): a second claim by ${p.label} is refused`, (await outcome(p.address, "claim", [badge.id])) === "AlreadyClaimed");
    gas[badge.name] ??= rc.gasUsed;
    claimed++;
  }
  if (claimed === 0) console.log(`      (${badge.name}: no sample wallet qualifies at this block, so only refusals were tested)`);
}
check("b", "a claimed badge can't be transferred", (await outcome(tilePlayer, "safeTransferFrom", [tilePlayer, SAMPLE_PLAYERS[1].address, 4n, 1n, "0x"])) === "Soulbound");
check("b", "badge 8 and race badges can't be claimed with claim()",
  (await outcome(tilePlayer, "claim", [8n])) === "UnknownBadge" && (await outcome(tilePlayer, "claim", [1004n])) === "UnknownBadge");

// ── c. Eligibility matches the game ────────────────────────────────────────────
for (const c of await checkEligibilityMatchesGame(pc, badges)) check("c", c.name, c.pass, c.detail);

// ── d. The Safe opens a race ───────────────────────────────────────────────────
/** Executes a Transaction Builder file through the Safe: threshold-many real signers approve, one executes. */
async function executeSafeBatch(step: string, batch: BatchFile) {
  const call = callFromBatch(batch);
  const [owners, threshold, nonce] = await Promise.all([
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getOwners" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getThreshold" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "nonce" }),
  ]);
  const hash = safeTxHash(call, nonce);
  const zero = "0x0000000000000000000000000000000000000000" as const;
  const onChain = await pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getTransactionHash", args: [call.to, call.value, call.data, 0, 0n, 0n, 0n, zero, zero, nonce] });
  check(step, "the Safe transaction hash printed for the signers equals the Safe's getTransactionHash", hash === onChain, `nonce ${nonce}`);
  const chosen = owners.slice(0, Number(threshold));
  const [executor, ...approvers] = chosen;
  for (const a of approvers) {
    const w = await impersonate(a, `signer ${a.slice(0, 6)}`);
    await receipt(await w.writeContract({ address: SAFE, abi: safeAbi, functionName: "approveHash", args: [hash] }));
  }
  const signatures = (`0x${[...chosen].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1))
    .map((o) => o.slice(2).toLowerCase().padStart(64, "0") + "0".repeat(64) + "01").join("")}`) as Hex;
  const exec = await impersonate(executor, `executor ${executor.slice(0, 6)}`);
  const rc = await receipt(await exec.writeContract({ address: SAFE, abi: safeAbi, functionName: "execTransaction", args: [call.to, call.value, call.data, 0, 0n, 0n, 0n, zero, zero, signatures] }));
  check(step, `the Safe executes it (${chosen.length} of ${owners.length} signers)`,
    rc.status === "success" && safeEvents(rc).some((e) => e.eventName === "ExecutionSuccess") && !safeEvents(rc).some((e) => e.eventName === "ExecutionFailure"),
    `gas ${rc.gasUsed}`);
  return rc;
}

const RACE = 4;
const listed = ["0x00C8279d4B7289b386b60B516151aD54c0cb26C7", "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247", "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4"] as Address[];
const tree = buildRaceTree(RACE, listed);
const race: RaceFile = { raceId: RACE, badgeId: tree.badgeId, title: "Rehearsal race", root: tree.root, proofs: tree.proofs };
check("d", "before the Safe acts, the race is closed", (await outcome(listed[0], "claimRace", [RACE, tree.proofs[listed[0]]])) === "RaceClosed");
const openRc = await executeSafeBatch("d", txBuilderBatch({ to: badges, value: 0n, data: setRaceRootCalldata(RACE, tree.root), name: "open race", description: "rehearsal" }));
check("d", "RaceRootSet(4, root) is emitted", badgeEvents(openRc, badges).some((e) => e.eventName === "RaceRootSet" && e.args.raceId === RACE && e.args.root === tree.root));
for (const c of await checkRaceOnChain(pc, badges, race, { requireMetadata: false })) check("d", `go-live race check: ${c.name}`, c.pass, c.detail);
const racer = await impersonate(listed[1], "listed wallet");
const raceRc = await receipt(await racer.writeContract({ address: badges, abi: badgesAbi, functionName: "claimRace", args: [RACE, tree.proofs[listed[1]]] }));
check("d", "a listed wallet claims badge 1004", raceRc.status === "success" && (await pc.readContract({ address: badges, abi: badgesAbi, functionName: "hasBadge", args: [listed[1], 1004n] })), `gas ${raceRc.gasUsed}`);
check("d", "an unlisted wallet can't use a listed wallet's proof", (await outcome(tilePlayer, "claimRace", [RACE, tree.proofs[listed[0]]])) === "NotEligible");

// ── e. The Safe closes it ──────────────────────────────────────────────────────
await executeSafeBatch("e", txBuilderBatch({ to: badges, value: 0n, data: setRaceRootCalldata(RACE, `0x${"00".repeat(32)}`), name: "close race", description: "rehearsal" }));
check("e", "after closing, a listed wallet that hadn't claimed is refused", (await outcome(listed[0], "claimRace", [RACE, tree.proofs[listed[0]]])) === "RaceClosed");
check("e", "the badge claimed before closing stays", await pc.readContract({ address: badges, abi: badgesAbi, functionName: "hasBadge", args: [listed[1], 1004n] }));

// ── f. First UBI contribution: the real contributor list ──────────────────────
const UBI_FROM_BLOCK = 84_919_897n; // the UBI upgrade (Upgraded → 0xe636…16bd, tx 0x05d6…0cb6)
const ubiEvent = parseAbiItem("event UbiContribution(address indexed buyer, uint8 indexed item, uint256 itemId, uint256 quantity, uint256 amountPaid, uint256 contribution, address indexed recipient)");
const buyers = new Set<Address>();
// Small ranges: public Celo RPCs refuse large eth_getLogs ranges (Ankr: "Block range is too large").
const LOG_CHUNK = BigInt(process.env.LOG_CHUNK ?? 1_000);
for (let from = UBI_FROM_BLOCK; from <= forkBlock; from += LOG_CHUNK) {
  const to = from + LOG_CHUNK - 1n > forkBlock ? forkBlock : from + LOG_CHUNK - 1n;
  for (const l of await pc.getLogs({ address: PROXY, event: ubiEvent, fromBlock: from, toBlock: to })) buyers.add(getAddress(l.args.buyer!));
}
check("f", "the fork has UbiContribution events since the upgrade block", buyers.size > 0, `${buyers.size} contributor(s): ${[...buyers].join(", ")} (rehearsal list: team wallets not excluded)`);
const contributors = [...buyers];
const ubiTree = buildUbiTree(contributors);
const ubiFile: UbiFile = { badgeId: 8, root: ubiTree.root, listedThroughBlock: Number(forkBlock), proofs: ubiTree.proofs };
const outsider = contributors.includes(tilePlayer) ? SAMPLE_PLAYERS[1].address : tilePlayer;
check("f", "before the Safe acts, contributor claims are closed", (await outcome(contributors[0], "claimUbiContributor", [ubiTree.proofs[contributors[0]]])) === "UbiListClosed");
const ubiRc = await executeSafeBatch("f", txBuilderBatch({ to: badges, value: 0n, data: setUbiRootCalldata(ubiTree.root), name: "open UBI list", description: "rehearsal" }));
check("f", "UbiContributorRootSet(root) is emitted", badgeEvents(ubiRc, badges).some((e) => e.eventName === "UbiContributorRootSet" && e.args.root === ubiTree.root));
for (const c of await checkUbiOnChain(pc, badges, ubiFile)) check("f", `go-live UBI check: ${c.name}`, c.pass, c.detail);
const contributor = await impersonate(contributors[0], "UBI contributor");
const ubiClaimRc = await receipt(await contributor.writeContract({ address: badges, abi: badgesAbi, functionName: "claimUbiContributor", args: [ubiTree.proofs[contributors[0]]] }));
check("f", "a contributor claims First UBI contribution (8)", ubiClaimRc.status === "success" && (await pc.readContract({ address: badges, abi: badgesAbi, functionName: "hasBadge", args: [contributors[0], 8n] })), `gas ${ubiClaimRc.gasUsed}`);
check("f", "a non-contributor can't use a contributor's proof", (await outcome(outsider, "claimUbiContributor", [ubiTree.proofs[contributors[0]]])) === "NotEligible");

// ── g. A longer list, then closed ─────────────────────────────────────────────
const grown = buildUbiTree([...contributors, outsider]);
check("g", "the longer list (one rehearsal-only wallet added) is closed to the new wallet until the Safe sets it", (await outcome(outsider, "claimUbiContributor", [grown.proofs[outsider]])) === "NotEligible");
await executeSafeBatch("g", txBuilderBatch({ to: badges, value: 0n, data: setUbiRootCalldata(grown.root), name: "longer UBI list", description: "rehearsal" }));
const newcomer = await impersonate(outsider, "rehearsal-only contributor");
const growRc = await receipt(await newcomer.writeContract({ address: badges, abi: badgesAbi, functionName: "claimUbiContributor", args: [grown.proofs[outsider]] }));
check("g", "the wallet added by the longer list claims", growRc.status === "success", `gas ${growRc.gasUsed}`);
check("g", "the earlier contributor's badge stays, and it can't claim twice",
  (await pc.readContract({ address: badges, abi: badgesAbi, functionName: "hasBadge", args: [contributors[0], 8n] })) &&
  (await outcome(contributors[0], "claimUbiContributor", [grown.proofs[contributors[0]]])) === "AlreadyClaimed");
await executeSafeBatch("g", txBuilderBatch({ to: badges, value: 0n, data: setUbiRootCalldata(`0x${"00".repeat(32)}`), name: "close UBI list", description: "rehearsal" }));
check("g", "after closing, contributor claims are refused", (await outcome(SAMPLE_PLAYERS[2].address, "claimUbiContributor", [[]])) === "UbiListClosed");

console.log(`\nGas: deploy ${deployRc.gasUsed}; ${Object.entries(gas).map(([k, v]) => `${k} ${v}`).join("; ")}; race claim ${raceRc.gasUsed}; UBI claim ${ubiClaimRc.gasUsed}; Safe open race ${openRc.gasUsed}; Safe open UBI list ${ubiRc.gasUsed}`);
if (topUps.length) console.log(`\nFork-only gas top-ups:\n  ${topUps.join("\n  ")}`);
const failed = checks.filter((c) => !c.pass).length;
console.log(failed === 0 ? `\nREHEARSAL PASSED: ${checks.length} of ${checks.length} checks` : `\nREHEARSAL FAILED: ${failed} of ${checks.length} checks`);
if (failed) process.exit(1);
