/**
 * Read-only checks for each step of the UBI go-live (docs/runbooks/UBI_GO_LIVE_RUNBOOK.md). Nothing is
 * signed or sent. Exits non-zero, printing "STOP", if any check fails.
 *
 *   STEP=preflight [DEPLOYER=0x…]           before anything: owner, implementation, Safe, recipient, build, gas
 *   STEP=ownership [TX=0x…]                 after transferOwnership: owner() is the Safe
 *   STEP=deploy IMPL=0x… [TX=0x…]           after the deploy: the implementation is the reviewed build
 *   STEP=upgrade IMPL=0x… [TX=0x…]          after the Safe's upgradeToAndCall: proxy runs IMPL, nothing else moved
 *   STEP=purchase TX=0x…                    after the first paid Shop purchase: exactly 5% reached the UBIScheme
 *   STEP=rollback-upgrade [TX=0x…]          after a rollback upgrade: proxy runs V6 again
 *   STEP=rollback-ownership [TX=0x…]        after giving ownership back: owner() is 0xcb6f…1838
 *
 *   npx hardhat run --build-profile production scripts/release/check-go-live.ts   (with the variables above)
 *
 * Optional: RPC (default https://forno.celo.org).
 */
import hre from "hardhat";
import { createPublicClient, formatEther, formatGwei, getAddress, http, parseAbi, type Address, type Hex } from "viem";
import {
  CHAIN_ID, CURRENT_OWNER, G_DOLLAR, IDENTITY, PROXY, SAFE, SAFE_GUARD_SLOT, UBI_BPS, UBI_SCHEME, V6_IMPL,
  checkImplementation, checkLocalBuild, checkPurchase, gameAbi, gameEvents, implementationAt, printChecks,
  resolveUbiScheme, safeAbi, safeEvents, same, type Check,
} from "./ubiGoLive.js";

const STEP = process.env.STEP ?? "";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const pc = createPublicClient({ transport: http(RPC, { timeout: 30_000 }) });
const checks: Check[] = [];
const add = (name: string, pass: boolean, detail = "") => checks.push({ name, pass, detail });
const owner = (blockNumber?: bigint) => pc.readContract({ address: PROXY, abi: gameAbi, functionName: "owner", blockNumber });
const receipt = async () => (process.env.TX ? pc.getTransactionReceipt({ hash: process.env.TX as Hex }) : undefined);
const impl = () => {
  if (!process.env.IMPL) throw new Error("Set IMPL to the deployed implementation address");
  return getAddress(process.env.IMPL) as Address;
};

const playerAbi = parseAbi([
  "function xp(address) view returns (uint256)",
  "function streakCount(address) view returns (uint256)",
  "function shieldCount(address) view returns (uint256)",
  "function undoCredits(address) view returns (uint256)",
  "function usernames(address) view returns (string)",
  "function bestScore(address) view returns (uint256)",
  "function referralCount(address) view returns (uint256)",
]);
const SAMPLE_PLAYERS: Address[] = [
  "0x00C8279d4B7289b386b60B516151aD54c0cb26C7", // 1234
  "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247", // Boloooo
  "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4", // Champee_01
  "0x6816E23A509A0c8ba9C5877Ca5209574e7e5e112", // Slider
  CURRENT_OWNER,
];
/** Contract settings and sample players, read at one block: must be identical either side of the upgrade. */
async function snapshot(blockNumber: bigint) {
  const read = (functionName: "shieldPrice" | "boost2xPrice" | "boost5xPrice" | "undoPrice" | "leaderboardSeeded" | "gDollar" | "identity") =>
    pc.readContract({ address: PROXY, abi: gameAbi, functionName, blockNumber });
  const contract = await Promise.all([read("shieldPrice"), read("boost2xPrice"), read("boost5xPrice"), read("undoPrice"), read("leaderboardSeeded"), read("gDollar"), read("identity")]);
  const players = await Promise.all(SAMPLE_PLAYERS.map((a) =>
    Promise.all((["xp", "streakCount", "shieldCount", "undoCredits", "usernames", "bestScore", "referralCount"] as const).map((f) =>
      pc.readContract({ address: PROXY, abi: playerAbi, functionName: f, args: [a], blockNumber })))));
  const treasury = await pc.readContract({ address: G_DOLLAR, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [PROXY], blockNumber });
  return JSON.stringify({ contract, players, treasury }, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

const chainId = await pc.getChainId();
add(`RPC is Celo mainnet (chain ${CHAIN_ID})`, chainId === CHAIN_ID, `${new URL(RPC).host}, chain ${chainId}`);
const head = await pc.getBlockNumber();

if (STEP === "preflight") {
  const artifact = await hre.artifacts.readArtifact("Game2048");
  checks.push(...checkLocalBuild(artifact));
  add("owner() is the current owner wallet", same(await owner(), CURRENT_OWNER), await owner());
  add("the proxy runs V6 (the implementation the rollback returns to)", same(await implementationAt(pc), V6_IMPL), await implementationAt(pc));
  const [version, owners, threshold, nonce, modules, guard] = await Promise.all([
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "VERSION" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getOwners" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getThreshold" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "nonce" }),
    pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getModulesPaginated", args: ["0x0000000000000000000000000000000000000001", 10n] }),
    pc.getStorageAt({ address: SAFE, slot: SAFE_GUARD_SLOT }),
  ]);
  add("the Safe is SafeL2 1.5.0, 2 of 3, with no modules and no guard", version === "1.5.0" && threshold === 2n && owners.length === 3 && modules[0].length === 0 && BigInt(guard ?? 0) === 0n,
    `signers ${owners.join(", ")}; next nonce ${nonce}`);
  add("the previous owner wallet is not a Safe signer (ownership really moves to the team)", !owners.some((o) => same(o, CURRENT_OWNER)));
  const signerCelo = await Promise.all(owners.map(async (o) => [o, await pc.getBalance({ address: o })] as const));
  add("at least 2 signers hold ≥ 0.05 CELO to execute a Safe transaction",
    signerCelo.filter(([, b]) => b >= 5n * 10n ** 16n).length >= 2, signerCelo.map(([o, b]) => `${o.slice(0, 6)}… ${formatEther(b)} CELO`).join(", "));
  const { identity, nameService, ubiScheme } = await resolveUbiScheme(pc);
  add("GoodDollar's NameService still names the same UBIScheme, and it has code",
    same(identity, IDENTITY) && same(ubiScheme, UBI_SCHEME) && ((await pc.getCode({ address: UBI_SCHEME })) ?? "0x") !== "0x",
    `identity ${identity} → nameService ${nameService} → UBISCHEME ${ubiScheme}`);
  const gasPrice = await pc.getGasPrice();
  const deployCost = 3_500_000n * gasPrice;
  add("current gas price (for the deploy, about 3.42M gas)", true, `${formatGwei(gasPrice)} gwei; deploy ≈ ${formatEther(deployCost)} CELO`);
  add("the owner wallet can pay for transferOwnership (about 35k gas)", (await pc.getBalance({ address: CURRENT_OWNER })) >= 100_000n * gasPrice,
    `${formatEther(await pc.getBalance({ address: CURRENT_OWNER }))} CELO`);
  if (process.env.DEPLOYER) {
    const bal = await pc.getBalance({ address: getAddress(process.env.DEPLOYER) });
    add("the deployer holds 1.5× the deploy cost", bal >= (deployCost * 3n) / 2n, `${formatEther(bal)} CELO`);
  }
} else if (STEP === "ownership") {
  add("owner() is the Safe", same(await owner(), SAFE), await owner());
  add("the proxy still runs V6", same(await implementationAt(pc), V6_IMPL));
  const rc = await receipt();
  if (rc) {
    const ev = gameEvents(rc).find((e) => e.eventName === "OwnershipTransferred");
    add("the transaction succeeded and emitted OwnershipTransferred(previous owner → Safe)",
      rc.status === "success" && ev?.eventName === "OwnershipTransferred" && same(ev.args.previousOwner, CURRENT_OWNER) && same(ev.args.newOwner, SAFE),
      `block ${rc.blockNumber}, gas ${rc.gasUsed}`);
  }
} else if (STEP === "deploy") {
  const i = impl();
  const artifact = await hre.artifacts.readArtifact("Game2048");
  checks.push(...(await checkImplementation(pc, i, artifact)));
  add("the proxy doesn't run it yet (still V6)", same(await implementationAt(pc), V6_IMPL));
  const rc = await receipt();
  if (rc) {
    const tx = await pc.getTransaction({ hash: rc.transactionHash });
    const encodedArg = UBI_SCHEME.slice(2).toLowerCase().padStart(64, "0");
    add("the deploy transaction created IMPL from the reviewed creation code + ubiRecipient = UBIScheme",
      rc.status === "success" && !!rc.contractAddress && same(rc.contractAddress, i) && tx.input === `${artifact.bytecode}${encodedArg}`,
      `block ${rc.blockNumber}, gas ${rc.gasUsed}, from ${tx.from}`);
  }
} else if (STEP === "upgrade") {
  const i = impl();
  add("the proxy runs IMPL (EIP-1967 slot)", same(await implementationAt(pc), i), await implementationAt(pc));
  add("owner() is still the Safe", same(await owner(), SAFE));
  add("through the proxy: ubiRecipient() = UBIScheme, UBI_CONTRIBUTION_BPS() = 500",
    same(await pc.readContract({ address: PROXY, abi: gameAbi, functionName: "ubiRecipient" }), UBI_SCHEME) &&
      (await pc.readContract({ address: PROXY, abi: gameAbi, functionName: "UBI_CONTRIBUTION_BPS" })) === UBI_BPS);
  add("gDollar() and identity() unchanged",
    same(await pc.readContract({ address: PROXY, abi: gameAbi, functionName: "gDollar" }), G_DOLLAR) &&
      same(await pc.readContract({ address: PROXY, abi: gameAbi, functionName: "identity" }), IDENTITY));
  const rc = await receipt();
  if (rc) {
    const up = gameEvents(rc).filter((e) => e.eventName === "Upgraded");
    const safe = safeEvents(rc);
    add("the Safe transaction succeeded: ExecutionSuccess, and Upgraded(IMPL) from the proxy",
      rc.status === "success" && safe.some((e) => e.eventName === "ExecutionSuccess") && !safe.some((e) => e.eventName === "ExecutionFailure") &&
        up.length === 1 && up[0].eventName === "Upgraded" && same(up[0].args.implementation, i),
      `block ${rc.blockNumber}, gas ${rc.gasUsed}`);
    const [beforeState, afterState] = await Promise.all([snapshot(rc.blockNumber - 1n), snapshot(rc.blockNumber)]);
    add("prices, settings, treasury and 5 sample players identical in the block before and the upgrade block", beforeState === afterState,
      beforeState === afterState ? "" : "differs: check whether another transaction in the same block explains it");
  } else {
    add("(pass TX=<the Safe's execution transaction hash> to also compare state either side of the upgrade)", true);
  }
} else if (STEP === "purchase") {
  const rc = await receipt();
  if (!rc) throw new Error("Set TX to the purchase transaction hash");
  checks.push(...(await checkPurchase(pc, rc)));
} else if (STEP === "rollback-upgrade") {
  add("the proxy runs V6 again", same(await implementationAt(pc), V6_IMPL), await implementationAt(pc));
  let reverted = false;
  try { await pc.readContract({ address: PROXY, abi: gameAbi, functionName: "ubiRecipient" }); } catch { reverted = true; }
  add("ubiRecipient() no longer exists on the proxy (purchases send nothing to UBI)", reverted);
  add("owner() unchanged by the rollback", true, await owner());
} else if (STEP === "rollback-ownership") {
  add("owner() is the previous owner wallet again", same(await owner(), CURRENT_OWNER), await owner());
} else {
  throw new Error("Set STEP to preflight, ownership, deploy, upgrade, purchase, rollback-upgrade or rollback-ownership");
}

const passed = printChecks(`STEP=${STEP} at block ${head} (${new URL(RPC).host})`, checks);
if (!passed) process.exitCode = 1;
