/**
 * Read-only checks for each step of the XP conversion go-live (docs/runbooks/XP_CONVERSION_GO_LIVE_RUNBOOK.md).
 * Nothing is signed or sent. Exits non-zero, printing "STOP", if any check fails.
 *
 *   STEP=preflight [DEPLOYER=0x…]        before anything: build, owner, live implementation, Safe, identity, treasury, gas
 *   STEP=deploy IMPL=0x… [TX=0x…]        after the deploy: the implementation is the reviewed build
 *   STEP=upgrade IMPL=0x… [TX=0x…]       after the Safe's upgradeToAndCall: proxy runs IMPL, nothing else moved, conversion off
 *   STEP=params [TX=0x…]                 after the Safe sets the parameters: the approved values, and the trial is funded
 *   STEP=convert TX=0x…                  after a conversion: XP moved from spendable to the week; the pool reserved once
 *   STEP=claim TX=0x…                    after a claim: paid XP × rate, rate ≤ ceiling, reserved down by exactly that
 *   STEP=status                          any time: settings, this week, reserved and free G$, the treasury alert
 *   STEP=rollback-upgrade [TX=0x…]       after a rollback: proxy runs UBI v3 again
 *
 *   npx hardhat run --build-profile production scripts/release/check-xp-conversion.ts   (with the variables above)
 *
 * Optional: RPC (default https://forno.celo.org).
 */
import hre from "hardhat";
import { createPublicClient, formatEther, formatGwei, getAddress, http, parseAbi, type Address, type Hex } from "viem";
import {
  APPROVED, CHAIN_ID, G_DOLLAR, IDENTITY, PREVIOUS_IMPL, PROXY, SAFE, SAFE_GUARD_SLOT, TEAM_WALLETS, TREASURY_ALERT_G, TRIAL_WEEKS, UBI_SCHEME,
  checkLocalXpBuild, checkPreviousImplementation, checkXpImplementation, conversionState, g$, gTransfers, identityAbi,
  implementationAt, printChecks, safeAbi, safeEvents, same, xpEvents, xpGameAbi, type Check,
} from "./xpConversionGoLive.js";

const STEP = process.env.STEP ?? "";
const RPC = process.env.RPC ?? "https://forno.celo.org";
const pc = createPublicClient({ transport: http(RPC, { timeout: 30_000 }) });
const checks: Check[] = [];
const add = (name: string, pass: boolean, detail = "") => checks.push({ name, pass, detail });
const ownerAbi = parseAbi([
  "function owner() view returns (address)",
  "function gDollar() view returns (address)",
  "function identity() view returns (address)",
  "function ubiRecipient() view returns (address)",
  "function UBI_CONTRIBUTION_BPS() view returns (uint256)",
]);
const owner = (blockNumber?: bigint) => pc.readContract({ address: PROXY, abi: ownerAbi, functionName: "owner", blockNumber });
const receipt = async () => (process.env.TX ? pc.getTransactionReceipt({ hash: process.env.TX as Hex }) : undefined);
const impl = () => {
  if (!process.env.IMPL) throw new Error("Set IMPL to the deployed implementation address");
  return getAddress(process.env.IMPL) as Address;
};
const read = <T>(functionName: string, args: unknown[] = [], blockNumber?: bigint) =>
  pc.readContract({ address: PROXY, abi: xpGameAbi, functionName, args, blockNumber } as never) as Promise<T>;

const playerAbi = parseAbi([
  "function xp(address) view returns (uint256)",
  "function streakCount(address) view returns (uint256)",
  "function shieldCount(address) view returns (uint256)",
  "function undoCredits(address) view returns (uint256)",
  "function usernames(address) view returns (string)",
  "function bestScore(address) view returns (uint256)",
  "function bestTile(address) view returns (uint32)",
  "function claimedMilestones(address) view returns (uint8)",
  "function referralCount(address) view returns (uint256)",
  "function shieldPrice() view returns (uint256)",
  "function boost2xPrice() view returns (uint256)",
  "function boost5xPrice() view returns (uint256)",
  "function undoPrice() view returns (uint256)",
  "function leaderboardSeeded() view returns (bool)",
]);
const VERIFIED_SAMPLE: Address = "0x00C8279d4B7289b386b60B516151aD54c0cb26C7"; // 1234
const UNVERIFIED_SAMPLE: Address = "0x692B73866cc6073386e515003515aD6C1D37fb6c"; // TEN10
const SAMPLE_PLAYERS: Address[] = [
  VERIFIED_SAMPLE,
  "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247", // Boloooo
  "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4", // Champee_01
  "0x6816E23A509A0c8ba9C5877Ca5209574e7e5e112", // Slider
  "0xcb6f72152DB12546b21ef0dD5F614Ca532531838", // Soso (undo credits)
];
/** Settings, treasury and sample players, read at one block: identical either side of the upgrade. */
async function snapshot(blockNumber: bigint) {
  const c = (functionName: "shieldPrice" | "boost2xPrice" | "boost5xPrice" | "undoPrice" | "leaderboardSeeded") =>
    pc.readContract({ address: PROXY, abi: playerAbi, functionName, blockNumber });
  const g = (functionName: "gDollar" | "identity" | "ubiRecipient" | "UBI_CONTRIBUTION_BPS" | "owner") =>
    pc.readContract({ address: PROXY, abi: ownerAbi, functionName, blockNumber });
  const contract = await Promise.all([c("shieldPrice"), c("boost2xPrice"), c("boost5xPrice"), c("undoPrice"), c("leaderboardSeeded"), g("gDollar"), g("identity"), g("ubiRecipient"), g("UBI_CONTRIBUTION_BPS"), g("owner")]);
  const fields = ["xp", "streakCount", "shieldCount", "undoCredits", "usernames", "bestScore", "bestTile", "claimedMilestones", "referralCount"] as const;
  const players = await Promise.all(SAMPLE_PLAYERS.map((a) => Promise.all(fields.map((f) =>
    pc.readContract({ address: PROXY, abi: playerAbi, functionName: f, args: [a], blockNumber })))));
  const treasury = await pc.readContract({ address: G_DOLLAR, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [PROXY], blockNumber });
  return JSON.stringify({ contract, players, treasury }, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

const chainId = await pc.getChainId();
add(`RPC is Celo mainnet (chain ${CHAIN_ID})`, chainId === CHAIN_ID, `${new URL(RPC).host}, chain ${chainId}`);
const head = await pc.getBlockNumber();
/** The team's wallets: TEAM_WALLETS plus the Safe's signers, read on-chain. */
const teamWallets = async (): Promise<Address[]> =>
  [...TEAM_WALLETS, ...(await pc.readContract({ address: SAFE, abi: safeAbi, functionName: "getOwners" }))].map((a) => getAddress(a));

if (STEP === "preflight") {
  checks.push(...checkLocalXpBuild(await hre.artifacts.readArtifact("Game2048")));
  add("owner() is the Safe", same(await owner(), SAFE), await owner());
  checks.push(...(await checkPreviousImplementation(pc)));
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
  const signerCelo = await Promise.all(owners.map(async (o) => [o, await pc.getBalance({ address: o })] as const));
  add("at least 2 signers hold ≥ 0.05 CELO to execute a Safe transaction",
    signerCelo.filter(([, b]) => b >= 5n * 10n ** 16n).length >= 2, signerCelo.map(([o, b]) => `${o.slice(0, 6)}… ${formatEther(b)} CELO`).join(", "));
  const identity = await pc.readContract({ address: PROXY, abi: ownerAbi, functionName: "identity" });
  const rootOf = (a: Address) => pc.readContract({ address: identity, abi: identityAbi, functionName: "getWhitelistedRoot", args: [a] });
  const listed = (a: Address) => pc.readContract({ address: identity, abi: identityAbi, functionName: "isWhitelisted", args: [a] });
  const [vRoot, vListed, uRoot, uListed] = await Promise.all([rootOf(VERIFIED_SAMPLE), listed(VERIFIED_SAMPLE), rootOf(UNVERIFIED_SAMPLE), listed(UNVERIFIED_SAMPLE)]);
  add("GoodDollar Identity answers getWhitelistedRoot: a verified wallet is its own root, an unverified one has none",
    same(identity, IDENTITY) && vListed && same(vRoot, VERIFIED_SAMPLE) && !uListed && same(uRoot, "0x0000000000000000000000000000000000000000"),
    `1234 → ${vRoot}; TEN10 → ${uRoot}`);
  const balance = await pc.readContract({ address: G_DOLLAR, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [PROXY] });
  const trial = APPROVED.weeklyPool * TRIAL_WEEKS;
  add(`the treasury covers the ${TRIAL_WEEKS}-week trial (${g$(trial)}) and stays above the ${g$(TREASURY_ALERT_G)} alert`,
    balance >= trial + TREASURY_ALERT_G, `${g$(balance)}; after a full trial ${g$(balance - trial)}`);
  const gasPrice = await pc.getGasPrice();
  const deployCost = 4_300_000n * gasPrice;
  add("current gas price (for the deploy, about 4.3M gas)", true, `${formatGwei(gasPrice)} gwei; deploy ≈ ${formatEther(deployCost)} CELO`);
  if (process.env.DEPLOYER) {
    const bal = await pc.getBalance({ address: getAddress(process.env.DEPLOYER) });
    add("the deployer holds 1.5× the deploy cost", bal >= (deployCost * 3n) / 2n, `${formatEther(bal)} CELO`);
  }
} else if (STEP === "deploy") {
  const i = impl();
  const artifact = await hre.artifacts.readArtifact("Game2048");
  checks.push(...(await checkXpImplementation(pc, i, artifact)));
  add("the proxy doesn't run it yet (still UBI v3)", same(await implementationAt(pc), PREVIOUS_IMPL));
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
  add("through the proxy: ubiRecipient() = UBIScheme, UBI_CONTRIBUTION_BPS() = 500, gDollar() and identity() unchanged",
    same(await pc.readContract({ address: PROXY, abi: ownerAbi, functionName: "ubiRecipient" }), UBI_SCHEME) &&
      (await pc.readContract({ address: PROXY, abi: ownerAbi, functionName: "UBI_CONTRIBUTION_BPS" })) === 500n &&
      same(await pc.readContract({ address: PROXY, abi: ownerAbi, functionName: "gDollar" }), G_DOLLAR) &&
      same(await pc.readContract({ address: PROXY, abi: ownerAbi, functionName: "identity" }), IDENTITY));
  const s = await conversionState(pc);
  add("supportsXpConversion(), and conversion is off: pool, ceiling, minimum, cap and reserved all 0",
    (await read<boolean>("supportsXpConversion")) && s.weeklyPool === 0n && s.maxRatePerXp === 0n && s.minConversionXp === 0n && s.weeklyCapXp === 0n && s.reserved === 0n);
  let notPlayer = false;
  try {
    await pc.simulateContract({ address: PROXY, abi: xpGameAbi, functionName: "consumeUndo", args: [SAMPLE_PLAYERS[4]], account: VERIFIED_SAMPLE });
  } catch (e) { notPlayer = /NotPlayer|0xa717dfcc/.test(String(e)); }
  add("consumeUndo(someone else) reverts NotPlayer", notPlayer);
  const rc = await receipt();
  if (rc) {
    const up = xpEvents(rc).filter((e) => e.eventName === "Upgraded");
    const safe = safeEvents(rc);
    add("the Safe transaction succeeded: ExecutionSuccess, and Upgraded(IMPL) from the proxy",
      rc.status === "success" && safe.some((e) => e.eventName === "ExecutionSuccess") && !safe.some((e) => e.eventName === "ExecutionFailure") &&
        up.length === 1 && up[0].eventName === "Upgraded" && same(up[0].args.implementation, i),
      `block ${rc.blockNumber}, gas ${rc.gasUsed}`);
    const [beforeState, afterState] = await Promise.all([snapshot(rc.blockNumber - 1n), snapshot(rc.blockNumber)]);
    add("prices, settings, treasury and 5 sample players identical in the block before and the upgrade block", beforeState === afterState,
      beforeState === afterState ? "" : "differs: check whether another transaction in the same block explains it");
    const spendable = await Promise.all(SAMPLE_PLAYERS.map((a) => read<bigint>("spendableXp", [a], rc.blockNumber)));
    add("spendable XP starts at 0 for the sample players (only XP earned after the upgrade converts)", spendable.every((x) => x === 0n), spendable.join(", "));
  } else {
    add("(pass TX=<the Safe's execution transaction hash> to also compare state either side of the upgrade)", true);
  }
} else if (STEP === "params") {
  const s = await conversionState(pc);
  add("the parameters are the approved values: 10,000 G$ a week, 0.04 G$ per XP, minimum 1,000 XP, cap 50,000 XP",
    s.weeklyPool === APPROVED.weeklyPool && s.maxRatePerXp === APPROVED.maxRatePerXp && s.minConversionXp === APPROVED.minConversionXp && s.weeklyCapXp === APPROVED.weeklyCapXp,
    `${g$(s.weeklyPool)}, ${g$(s.maxRatePerXp)}/XP, ${s.minConversionXp}, ${s.weeklyCapXp}`);
  add(`the free treasury covers ${TRIAL_WEEKS} weeks of the pool`, s.free >= s.weeklyPool * TRIAL_WEEKS, `${g$(s.free)} free of ${g$(s.balance)}`);
  const rc = await receipt();
  if (rc) {
    const ev = xpEvents(rc).filter((e) => e.eventName === "ConversionParamsSet");
    add("the Safe transaction succeeded and emitted ConversionParamsSet with those values",
      rc.status === "success" && safeEvents(rc).some((e) => e.eventName === "ExecutionSuccess") && ev.length === 1 && ev[0].eventName === "ConversionParamsSet" &&
        ev[0].args.weeklyPool === s.weeklyPool && ev[0].args.maxRatePerXp === s.maxRatePerXp && ev[0].args.minConversionXp === s.minConversionXp && ev[0].args.weeklyCapXp === s.weeklyCapXp,
      `block ${rc.blockNumber}`);
  }
} else if (STEP === "convert") {
  const rc = await receipt();
  if (!rc) throw new Error("Set TX to the conversion transaction hash");
  const evs = xpEvents(rc);
  const conv = evs.flatMap((e) => (e.eventName === "XpConverted" ? [e.args] : []));
  const opened = evs.flatMap((e) => (e.eventName === "ConversionWeekOpened" ? [e.args] : []));
  add("the conversion succeeded and emitted exactly one XpConverted", rc.status === "success" && conv.length === 1, rc.transactionHash);
  const c = conv[0];
  if (c) {
    const b = rc.blockNumber;
    const [sp0, sp1, xp0, xp1, res0, res1, cv1] = await Promise.all([
      read<bigint>("spendableXp", [c.player], b - 1n), read<bigint>("spendableXp", [c.player], b),
      read<bigint>("xp", [c.player], b - 1n), read<bigint>("xp", [c.player], b),
      read<bigint>("conversionReserved", [], b - 1n), read<bigint>("conversionReserved", [], b),
      read<bigint>("convertedXp", [c.week, c.player], b),
    ]);
    const root = await pc.readContract({ address: IDENTITY, abi: identityAbi, functionName: "getWhitelistedRoot", args: [c.player], blockNumber: b });
    add("the converter's GoodDollar root is the one in the event, and not 0", same(root, c.root) && !same(root, "0x0000000000000000000000000000000000000000"), `${c.player} → ${root}`);
    add("spendable XP fell by exactly the XP converted; lifetime XP unchanged", sp0 - sp1 === c.xp && xp0 === xp1, `${c.xp} XP; spendable ${sp0} → ${sp1}; lifetime ${xp1}`);
    add("the week holds the player's XP", cv1 >= c.xp, `${cv1} XP this week`);
    add("the converter isn't a team wallet (team wallets don't convert: policy)", !(await teamWallets()).some((t) => same(t, c.player)), c.player);
    const pool = opened[0]?.pool ?? 0n;
    add(opened.length ? "this conversion opened the week: exactly its pool was reserved" : "the week was already open: nothing more reserved",
      res1 - res0 === pool && (opened.length === 0 || (opened[0].week === c.week && pool === (await read<bigint>("weeklyPool", [], b)))), `reserved ${g$(res0)} → ${g$(res1)}`);
    const bal = await pc.readContract({ address: G_DOLLAR, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [PROXY], blockNumber: b });
    add("reserved G$ ≤ the treasury balance", res1 <= bal, `${g$(res1)} ≤ ${g$(bal)}`);
  }
} else if (STEP === "claim") {
  const rc = await receipt();
  if (!rc) throw new Error("Set TX to the claim transaction hash");
  const evs = xpEvents(rc);
  const claims = evs.flatMap((e) => (e.eventName === "ConversionClaimed" ? [e.args] : []));
  const closes = evs.flatMap((e) => (e.eventName === "ConversionWeekClosed" ? [e.args] : []));
  add("the claim succeeded and emitted ConversionClaimed", rc.status === "success" && claims.length > 0, `${claims.length} week(s)`);
  let total = 0n, ok = true;
  for (const c of claims) {
    const [, , ceiling, rate, closed] = await read<readonly [bigint, bigint, bigint, bigint, boolean]>("conversionWeeks", [c.week], rc.blockNumber);
    ok &&= closed && rate <= ceiling && c.amount === c.xp * rate;
    total += c.amount;
  }
  add("each week is closed; paid = XP × rate; rate ≤ that week's ceiling", ok, claims.map((c) => `week ${c.week}: ${c.xp} XP → ${g$(c.amount)}`).join("; "));
  const player = claims[0]?.player;
  const paid = gTransfers(rc).filter((t) => same(t.from, PROXY) && player && same(t.to, player));
  add("one G$ transfer of exactly that total went from the game to the player", paid.length === (total > 0n ? 1 : 0) && (paid[0]?.value ?? 0n) === total, g$(total));
  const [res0, res1] = await Promise.all([read<bigint>("conversionReserved", [], rc.blockNumber - 1n), read<bigint>("conversionReserved", [], rc.blockNumber)]);
  const returned = closes.reduce((n, c) => n + c.returned, 0n);
  add("reserved fell by exactly what was paid plus what closing returned", res0 - res1 === total + returned, `${g$(res0)} → ${g$(res1)}; paid ${g$(total)}, returned ${g$(returned)}`);
} else if (STEP === "status") {
  const s = await conversionState(pc);
  const start = Number(await read<bigint>("weekStart", [s.week]));
  console.log(`\nWeek ${s.week} (from ${new Date(start * 1000).toISOString()}): pool ${g$(s.thisWeek.pool)}, ${s.thisWeek.totalXp} XP converted, estimate ${g$(s.thisWeek.estimate)}/XP`);
  console.log(`Settings: pool ${g$(s.weeklyPool)}/week, ceiling ${g$(s.maxRatePerXp)}/XP, minimum ${s.minConversionXp} XP, cap ${s.weeklyCapXp} XP${s.weeklyCapXp === 0n ? " (STOPPED)" : ""}`);
  console.log(`Treasury: ${g$(s.balance)}, reserved ${g$(s.reserved)}, free ${g$(s.free)}`);
  add("reserved G$ ≤ the treasury balance", s.reserved <= s.balance);
  add(`free treasury above the ${g$(TREASURY_ALERT_G)} alert`, s.free >= TREASURY_ALERT_G, g$(s.free));
  add("the free treasury can open next week's pool", s.weeklyPool === 0n || s.free >= s.weeklyPool, `${g$(s.free)} vs ${g$(s.weeklyPool)}`);
  const team = await teamWallets();
  const teamXp = await Promise.all(team.map((t) => read<bigint>("convertedXp", [s.week, t])));
  const converted = team.filter((_, i) => teamXp[i] > 0n);
  add("no team wallet converted XP this week (policy)", converted.length === 0, converted.length ? `converted: ${converted.join(", ")}` : `${team.length} team wallets checked`);
} else if (STEP === "rollback-upgrade") {
  add("the proxy runs UBI v3 again", same(await implementationAt(pc), PREVIOUS_IMPL), await implementationAt(pc));
  let gone = false;
  try { await read<boolean>("supportsXpConversion"); } catch { gone = true; }
  add("supportsXpConversion() is gone from the proxy", gone);
  add("owner() unchanged by the rollback (the Safe)", same(await owner(), SAFE));
} else {
  throw new Error("Set STEP to preflight, deploy, upgrade, params, convert, claim, status or rollback-upgrade");
}

const passed = printChecks(`STEP=${STEP} at block ${head} (${new URL(RPC).host})`, checks);
if (!passed) process.exitCode = 1;
