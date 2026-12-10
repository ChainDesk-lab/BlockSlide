/**
 * Shared values and checks for the XP to G$ conversion go-live (docs/runbooks/XP_CONVERSION_GO_LIVE_RUNBOOK.md).
 * Used by scripts/release/make-xp-conversion-safe-batch.ts, scripts/release/check-xp-conversion.ts and the
 * fork rehearsal scripts/checks/rehearse-xp-conversion.ts, so the rehearsal runs the same calldata, files and
 * checks as the real release. Nothing here signs or sends a transaction.
 */
import { decodeEventLog, encodeFunctionData, keccak256, parseAbi, type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { G_DOLLAR, IDENTITY, IMPL_SLOT, PROXY, UBI_BPS, UBI_SCHEME, gameAbi as ubiGameAbi, same, type Check } from "./ubiGoLive.js";

export { CHAIN_ID, G_DOLLAR, IDENTITY, IMPL_SLOT, PROXY, SAFE, SAFE_GUARD_SLOT, UBI_SCHEME, callFromBatch, erc20Abi, implementationAt, printChecks, safeAbi, safeEvents, safeTxHash, same, txBuilderBatch, upgradeCalldata } from "./ubiGoLive.js";
export type { BatchFile, Check, SafeCall } from "./ubiGoLive.js";

// ─── The release ────────────────────────────────────────────────────────────

/** The implementation the proxy runs today (UBI contribution v3, live since 9 Dec 2026): the rollback target. */
export const PREVIOUS_IMPL: Address = "0xE6365e2C4939bD10dd246d07eB193A528e0116Bd";

/** Approved 10 Dec 2026 (option B, 4-week trial from the game treasury). */
export const APPROVED = {
  weeklyPool: 10_000n * 10n ** 18n, // 10,000 G$ a week
  maxRatePerXp: 4n * 10n ** 16n,    // 0.04 G$ per XP → at most 2,000 G$ per person per week
  minConversionXp: 1_000n,
  weeklyCapXp: 50_000n,
} as const;
export const TRIAL_WEEKS = 4n;
/** The treasury alert threshold (frontend/src/lib/treasury.ts uses the same default). */
export const TREASURY_ALERT_G = 20_000n * 10n ** 18n;
/**
 * Team wallets don't convert (policy, approved 10 Dec 2026; the contract can't tell who is on the team). These are
 * the owner wallets of frontend/src/config/admins.ts and the Safe; the checks add the Safe's signers, read on-chain.
 */
export const TEAM_WALLETS: readonly Address[] = [
  "0x6816E23A509A0c8ba9C5877Ca5209574e7e5e112",
  "0xcb6f72152DB12546b21ef0dD5F614Ca532531838",
  "0x53C12c3F238F41a57282579aC659A1741375C773",
];

/**
 * The reviewed build of this release (solc 0.8.28, optimizer on, 200 runs). Pinned by
 * `npx hardhat run --build-profile production scripts/checks/check-storage-layout.ts` plus this file's
 * hashes: any change to contracts/Game2048.sol must update them in the same reviewed change.
 */
export const XP_BUILD = {
  creationKeccak: "0x87b42c5ef1b44db0a4b240f8bd549a3e8543ce7a4e814a7df7fe5c5cb8f2fcfe" as Hex,
  runtimeKeccakImmutablesZeroed: "0xc9aa608f4d9d8185b54ef1c2dc179820f02cc7ecf321baac7e59686c50d082c1" as Hex,
  runtimeBytes: 19_017,
};

// ─── ABI ────────────────────────────────────────────────────────────────────

export const xpGameAbi = parseAbi([
  "function supportsXpConversion() pure returns (bool)",
  "function spendableXp(address) view returns (uint256)",
  "function xp(address) view returns (uint256)",
  "function weeklyPool() view returns (uint256)",
  "function maxRatePerXp() view returns (uint256)",
  "function minConversionXp() view returns (uint256)",
  "function weeklyCapXp() view returns (uint256)",
  "function conversionReserved() view returns (uint256)",
  "function conversionWeeks(uint256) view returns (uint256 pool, uint256 totalXp, uint256 ceiling, uint256 rate, bool closed)",
  "function convertedXp(uint256, address) view returns (uint256)",
  "function personConvertedXp(uint256, address) view returns (uint256)",
  "function currentWeek() view returns (uint256)",
  "function weekStart(uint256) pure returns (uint256)",
  "function freeTreasury() view returns (uint256)",
  "function weekRate(uint256) view returns (uint256)",
  "function undoCredits(address) view returns (uint256)",
  "function consumeUndo(address player)",
  "function setConversionParams(uint256 pool, uint256 ceiling, uint256 minXp, uint256 capXp)",
  "function convertXp(uint256 amount)",
  "function closeWeek(uint256 week)",
  "function claimConversion(uint256[] weeks_)",
  "function withdrawTreasury(uint256 amount)",
  "event SpendableXpCredited(address indexed player, uint256 amount, uint256 total)",
  "event XpConverted(address indexed player, uint256 indexed week, uint256 xp, address indexed root)",
  "event ConversionWeekOpened(uint256 indexed week, uint256 pool, uint256 ceiling)",
  "event ConversionWeekClosed(uint256 indexed week, uint256 totalXp, uint256 rate, uint256 returned)",
  "event ConversionClaimed(address indexed player, uint256 indexed week, uint256 xp, uint256 amount)",
  "event ConversionParamsSet(uint256 weeklyPool, uint256 maxRatePerXp, uint256 minConversionXp, uint256 weeklyCapXp)",
  "event Upgraded(address indexed implementation)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "error NotPlayer()",
  "error ConversionOff()",
  "error NotVerifiedHuman()",
  "error AmountAboveFreeTreasury()",
]);
export const identityAbi = parseAbi([
  "function isWhitelisted(address) view returns (bool)",
  "function getWhitelistedRoot(address) view returns (address)",
]);

// ─── Calldata ───────────────────────────────────────────────────────────────

export const setParamsCalldata = (p: { weeklyPool: bigint; maxRatePerXp: bigint; minConversionXp: bigint; weeklyCapXp: bigint }) =>
  encodeFunctionData({ abi: xpGameAbi, functionName: "setConversionParams", args: [p.weeklyPool, p.maxRatePerXp, p.minConversionXp, p.weeklyCapXp] });

export const g$ = (wei: bigint) => {
  const neg = wei < 0n;
  const s = (neg ? -wei : wei).toString().padStart(19, "0");
  const frac = s.slice(-18).replace(/0+$/, "");
  return `${neg ? "−" : ""}${BigInt(s.slice(0, -18)).toLocaleString("en-US")}${frac ? `.${frac.slice(0, 4)}` : ""} G$`;
};

// ─── Checks ─────────────────────────────────────────────────────────────────

const ok = (name: string, pass: boolean, detail = ""): Check => ({ name, pass, detail });
const pad32 = (a: Address) => a.slice(2).toLowerCase().padStart(64, "0");

type Artifact = { bytecode: string; deployedBytecode: string; immutableReferences?: Record<string, { start: number; length: number }[]> };

/** Code at `address` with its immutables zeroed, and the immutable values found. */
function zeroImmutables(code: Hex, artifact: Artifact): { zeroed: Hex; values: Set<string> } {
  const refs = Object.values(artifact.immutableReferences ?? {}).flat();
  let z = code.slice(2);
  const values = new Set<string>();
  for (const { start, length } of refs) {
    values.add(z.slice(start * 2, (start + length) * 2));
    z = z.slice(0, start * 2) + "00".repeat(length) + z.slice((start + length) * 2);
  }
  return { zeroed: `0x${z}`, values };
}

/** The local build of Game2048 is this release's reviewed build. */
export function checkLocalXpBuild(artifact: Artifact): Check[] {
  return [
    ok("local build: creation code is the reviewed XP conversion build", keccak256(artifact.bytecode as Hex) === XP_BUILD.creationKeccak, keccak256(artifact.bytecode as Hex)),
    ok("local build: runtime code (immutables zeroed) is the reviewed XP conversion build", keccak256(artifact.deployedBytecode as Hex) === XP_BUILD.runtimeKeccakImmutablesZeroed, keccak256(artifact.deployedBytecode as Hex)),
  ];
}

/**
 * keccak256 of the deployed code at PREVIOUS_IMPL (15,425 bytes), read from forno and Ankr on 10 Dec 2026. That
 * code is the reviewed UBI v3 build (checked by STEP=deploy of the UBI go-live), and check-storage-layout.ts
 * shows master's Game2048.sol compiles to it, so the layout comparison is against what the proxy runs.
 */
export const PREVIOUS_IMPL_CODE_KECCAK: Hex = "0x53e6cbbefc22d7759c72868dfa342296cd1e959ad1a4f990a58431826f18ab89";

/** The proxy runs the previous implementation, and its code is the pinned UBI v3 code. */
export async function checkPreviousImplementation(pc: PublicClient): Promise<Check[]> {
  const raw = await pc.getStorageAt({ address: PROXY, slot: IMPL_SLOT });
  const impl = `0x${raw!.slice(26)}` as Address;
  const code = await pc.getCode({ address: PREVIOUS_IMPL });
  return [
    ok("the proxy runs the UBI v3 implementation 0xE636…16Bd (the rollback target)", same(impl, PREVIOUS_IMPL), impl),
    ok("its code is the pinned UBI v3 code (keccak 0x53e6cbbe…)", !!code && keccak256(code) === PREVIOUS_IMPL_CODE_KECCAK, code ? keccak256(code) : "no code"),
  ];
}

/** A deployed implementation is exactly this release's build, pays the same UBIScheme, and can't be initialized. */
export async function checkXpImplementation(pc: PublicClient, impl: Address, artifact: Artifact): Promise<Check[]> {
  const out = checkLocalXpBuild(artifact);
  const code = await pc.getCode({ address: impl });
  if (!code || code === "0x") return [...out, ok("implementation has code", false, `no code at ${impl}`)];
  const { zeroed, values } = zeroImmutables(code, artifact);
  out.push(ok(
    "deployed code is the reviewed build; its only immutables are ubiRecipient = UBIScheme and __self = itself",
    zeroed === artifact.deployedBytecode && keccak256(zeroed) === XP_BUILD.runtimeKeccakImmutablesZeroed &&
      values.size === 2 && values.has(pad32(UBI_SCHEME)) && values.has(pad32(impl)),
    `${(code.length - 2) / 2} bytes`,
  ));
  const read = { address: impl, abi: ubiGameAbi } as const;
  out.push(ok(
    "ubiRecipient() = UBIScheme, UBI_CONTRIBUTION_BPS() = 500, proxiableUUID() = EIP-1967 slot, supportsXpConversion()",
    same(await pc.readContract({ ...read, functionName: "ubiRecipient" }), UBI_SCHEME) &&
      (await pc.readContract({ ...read, functionName: "UBI_CONTRIBUTION_BPS" })) === UBI_BPS &&
      (await pc.readContract({ ...read, functionName: "proxiableUUID" })) === IMPL_SLOT &&
      (await pc.readContract({ address: impl, abi: xpGameAbi, functionName: "supportsXpConversion" })) === true,
  ));
  let locked = false;
  try {
    await pc.simulateContract({ ...read, functionName: "initialize", args: [G_DOLLAR, IDENTITY], account: impl });
  } catch (e) {
    locked = /InvalidInitialization|0xf92ee8a9/.test(String(e));
  }
  out.push(ok("the implementation's initializers are disabled", locked));
  return out;
}

/** Conversion settings and treasury, read through the proxy. */
export async function conversionState(pc: PublicClient, blockNumber?: bigint) {
  const r = <T>(functionName: string, args: unknown[] = []) =>
    pc.readContract({ address: PROXY, abi: xpGameAbi, functionName, args, blockNumber } as never) as Promise<T>;
  const [weeklyPool, maxRatePerXp, minConversionXp, weeklyCapXp, reserved, week, free] = await Promise.all([
    r<bigint>("weeklyPool"), r<bigint>("maxRatePerXp"), r<bigint>("minConversionXp"), r<bigint>("weeklyCapXp"),
    r<bigint>("conversionReserved"), r<bigint>("currentWeek"), r<bigint>("freeTreasury"),
  ]);
  const balance = await pc.readContract({ address: G_DOLLAR, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [PROXY], blockNumber });
  const [pool, totalXp, ceiling, rate, closed] = await r<readonly [bigint, bigint, bigint, bigint, boolean]>("conversionWeeks", [week]);
  const estimate = await r<bigint>("weekRate", [week]);
  return { weeklyPool, maxRatePerXp, minConversionXp, weeklyCapXp, reserved, balance, free, week, thisWeek: { pool, totalXp, ceiling, rate, closed, estimate } };
}

/** Decoded conversion events of the game in a receipt. */
export const xpEvents = (receipt: TransactionReceipt) =>
  receipt.logs.filter((l) => same(l.address, PROXY)).flatMap((l) => {
    try { return [decodeEventLog({ abi: xpGameAbi, data: l.data, topics: l.topics })]; } catch { return []; }
  });

/** G$ transfers in a receipt (the G$ token's Transfer events). */
export const gTransfers = (receipt: TransactionReceipt) =>
  receipt.logs.filter((l) => same(l.address, G_DOLLAR)).flatMap((l) => {
    try {
      const ev = decodeEventLog({ abi: xpGameAbi, data: l.data, topics: l.topics });
      return ev.eventName === "Transfer" ? [ev.args as { from: Address; to: Address; value: bigint }] : [];
    } catch { return []; }
  });
