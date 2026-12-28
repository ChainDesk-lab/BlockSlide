// Reads and converts XP for the profile card. Reads are only made while the flag is on (see xpConversion.ts).
import { useState } from "react";
import { parseAbi, type Abi } from "viem";
import { encodeFunctionData, toHex } from "viem";
import { usePublicClient, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { useAuth } from "../auth/AuthContext";
import { useSigner } from "./useSigner";
import { GAME2048_ADDRESS, IDENTITY_ADDRESS, CONTRACT_DEPLOYED, G_DOLLAR_ADDRESS } from "../lib/constants";
import {
  claimRows, currentWeek, finishedWeeks, type ClaimRows, type ConversionParams, type WeekState,
} from "../lib/xpConversion";

export const XP_CONVERSION_ABI = parseAbi([
  "function spendableXp(address) view returns (uint256)",
  "function xp(address) view returns (uint256)",
  "function conversionReserved() view returns (uint256)",
  "function conversionParams() view returns (uint256 pool, uint256 ceiling, uint256 minXp, uint256 capXp)",
  "function conversionWeeks(uint256) view returns (uint256 pool, uint256 totalXp, uint256 ceiling, uint256 rate, bool closed)",
  "function personConvertedXp(uint256, address) view returns (uint256)",
  "function convertXp(uint256 amount)",
  "function convertedXp(uint256, address) view returns (uint256)",
  "function claimConversion(uint256[] weeks_)",
  "function IMPLEMENTATION_VERSION() view returns (uint256)",
]);

const G_DOLLAR_BALANCE_ABI = parseAbi(["function balanceOf(address) view returns (uint256)"]);

const IDENTITY_ROOT_ABI = parseAbi(["function getWhitelistedRoot(address user) view returns (address)"]);

export type ConvertStatus = "idle" | "signing" | "confirming" | "done" | "error";

export interface XpConversionData {
  spendableXp: bigint | null;
  params: ConversionParams | null;
  week: WeekState | null;
  personConvertedXp: bigint;
  /** Lifetime XP (contract xp). */
  totalXp: bigint | null;
  /** Free G$ in the contract: balance minus reserved. Null while unknown. */
  freeWei: bigint | null;
  /** The chain has the conversion contract (IMPLEMENTATION_VERSION >= 9). False on a build without it. */
  live: boolean;
  loading: boolean;
  nowSec: number;
  refetch: () => void;
}

/** Reads the player's spendable XP, the live settings, this week's pool and the wallet's weekly total. */
export function useXpConversion(address: `0x${string}` | undefined, nowMs: number): XpConversionData {
  const enabled = !!address && CONTRACT_DEPLOYED;
  const nowSec = Math.floor(nowMs / 1000);
  const week = currentWeek(nowSec);
  const version = useReadContract({
    address: GAME2048_ADDRESS, abi: XP_CONVERSION_ABI, functionName: "IMPLEMENTATION_VERSION",
    query: { enabled, staleTime: 60_000 },
  });
  const root = useReadContract({
    address: IDENTITY_ADDRESS, abi: IDENTITY_ROOT_ABI as Abi, functionName: "getWhitelistedRoot", args: address ? [address] : undefined,
    query: { enabled, staleTime: 60_000 },
  });
  const live = Number(version.data ?? 0) >= 9;
  const reads = useReadContracts({
    contracts: [
      { address: GAME2048_ADDRESS, abi: XP_CONVERSION_ABI, functionName: "spendableXp", args: [address ?? "0x0000000000000000000000000000000000000000"] },
      { address: GAME2048_ADDRESS, abi: XP_CONVERSION_ABI, functionName: "conversionParams" },
      { address: GAME2048_ADDRESS, abi: XP_CONVERSION_ABI, functionName: "conversionWeeks", args: [week] },
      { address: GAME2048_ADDRESS, abi: XP_CONVERSION_ABI, functionName: "personConvertedXp", args: [week, (root.data as `0x${string}` | undefined) ?? "0x0000000000000000000000000000000000000000"] },
      { address: GAME2048_ADDRESS, abi: XP_CONVERSION_ABI, functionName: "xp", args: [address ?? "0x0000000000000000000000000000000000000000"] },
      { address: GAME2048_ADDRESS, abi: XP_CONVERSION_ABI, functionName: "conversionReserved" },
      { address: G_DOLLAR_ADDRESS, abi: G_DOLLAR_BALANCE_ABI, functionName: "balanceOf", args: [GAME2048_ADDRESS] },
    ],
    query: { enabled: enabled && live, refetchInterval: 60_000, staleTime: 15_000 },
  });
  const d = reads.data;
  const ok = (i: number) => d?.[i]?.status === "success" ? d[i].result : undefined;
  const p = ok(1) as readonly [bigint, bigint, bigint, bigint] | undefined;
  const w = ok(2) as readonly [bigint, bigint, bigint, bigint, boolean] | undefined;
  const spendable = ok(0) as bigint | undefined;
  const reserved = ok(5) as bigint | undefined;
  const balance = ok(6) as bigint | undefined;
  return {
    totalXp: (ok(4) as bigint | undefined) ?? null,
    freeWei: balance === undefined || reserved === undefined ? null : balance > reserved ? balance - reserved : 0n,
    spendableXp: spendable ?? null,
    params: p ? { pool: p[0], ceiling: p[1], minXp: p[2], capXp: p[3] } : null,
    week: w ? { pool: w[0], totalXp: w[1], ceiling: w[2], rate: w[3], closed: w[4] } : null,
    personConvertedXp: (ok(3) as bigint | undefined) ?? 0n,
    live,
    loading: reads.isLoading,
    nowSec,
    refetch: () => { void reads.refetch(); void root.refetch(); },
  };
}

/** Sends one conversion-contract call (convertXp or claimConversion) from the wallet and waits for it. */
async function sendConversionCall(
  publicClient: ReturnType<typeof usePublicClient>,
  writeContractAsync: ReturnType<typeof useWriteContract>["writeContractAsync"],
  authType: ReturnType<typeof useAuth>["authType"],
  signer: unknown,
  call: { functionName: "convertXp" | "claimConversion"; args: readonly unknown[] },
  from: `0x${string}` | undefined,
  onSent: () => void,
): Promise<void> {
  let hash: `0x${string}`;
  if (authType !== "magic") {
    hash = await writeContractAsync({
      address: GAME2048_ADDRESS,
      abi: XP_CONVERSION_ABI,
      functionName: call.functionName,
      args: call.args,
    } as never);
  } else {
    // Email wallets sign through Magic's provider, the same way the daily claim does.
    if (!signer || !publicClient || !from) throw new Error("Your wallet is still connecting. Try again in a moment.");
    const data = encodeFunctionData({ abi: XP_CONVERSION_ABI, functionName: call.functionName, args: call.args } as never);
    const [gas, gasPrice] = await Promise.all([
      publicClient.estimateGas({ account: from, to: GAME2048_ADDRESS, data }),
      publicClient.getGasPrice(),
    ]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    hash = (await (signer as any).request({
      method: "eth_sendTransaction",
      params: [{ from, to: GAME2048_ADDRESS, data, gas: toHex((gas * 12n) / 10n), gasPrice: toHex((gasPrice * 12n) / 10n) }],
    })) as `0x${string}`;
  }
  onSent();
  if (publicClient) await publicClient.waitForTransactionReceipt({ hash });
}

/** Maps a failed wallet call to the card's state: a "no" in the wallet is not an error. */
function isWalletRefusal(e: unknown): boolean {
  const msg = (e as Error)?.message ?? "";
  return /user rejected|user denied|rejected the request/i.test(msg);
}

/** Converts `amount` XP. Reports a plain status; the raw wallet or RPC text never reaches the player. */
export function useConvertXp() {
  const publicClient = usePublicClient({ chainId: 42220 });
  const { writeContractAsync } = useWriteContract();
  const { authType } = useAuth();
  const { signer } = useSigner();
  const [status, setStatus] = useState<ConvertStatus>("idle");
  const [error, setError] = useState<string | null>(null);

  const convert = async (amount: bigint, from?: `0x${string}`): Promise<boolean> => {
    if (!CONTRACT_DEPLOYED) return false;
    setError(null);
    setStatus("signing");
    try {
      await sendConversionCall(publicClient, writeContractAsync, authType, signer, { functionName: "convertXp", args: [amount] }, from, () => setStatus("confirming"));
      setStatus("done");
      window.dispatchEvent(new Event("xpConversionChanged"));
      return true;
    } catch (e) {
      if (isWalletRefusal(e)) { setStatus("idle"); return false; }
      setStatus("error");
      setError("The conversion didn't go through. Check your XP, then try again.");
      return false;
    }
  };

  const reset = () => { setStatus("idle"); setError(null); };
  return { status, error, convert, reset };
}

/**
 * The finished weeks this wallet can still claim, with what each pays. Reads the same public views the
 * contract uses (convertedXp, conversionWeeks), for the last CLAIM_SCAN_WEEKS weeks. Nothing expires.
 */
export function useConversionClaims(address: `0x${string}` | undefined, nowMs: number, live: boolean): ClaimRows & { loading: boolean; weeks: bigint[]; refetch: () => void } {
  const enabled = !!address && CONTRACT_DEPLOYED && live;
  const weeks = finishedWeeks(Math.floor(nowMs / 1000));
  const reads = useReadContracts({
    contracts: weeks.flatMap((w) => [
      { address: GAME2048_ADDRESS, abi: XP_CONVERSION_ABI, functionName: "convertedXp", args: [w, address ?? "0x0000000000000000000000000000000000000000"] },
      { address: GAME2048_ADDRESS, abi: XP_CONVERSION_ABI, functionName: "conversionWeeks", args: [w] },
    ]),
    query: { enabled: enabled && weeks.length > 0, refetchInterval: 60_000, staleTime: 15_000 },
  });
  const d = reads.data;
  const entries = weeks.map((week, i) => {
    const xpRes = d?.[2 * i];
    const stRes = d?.[2 * i + 1];
    const xp = xpRes?.status === "success" ? (xpRes.result as bigint) : 0n;
    const st = stRes?.status === "success" ? (stRes.result as unknown as readonly [bigint, bigint, bigint, bigint, boolean]) : undefined;
    return { week, xp, state: st ? { pool: st[0], totalXp: st[1], ceiling: st[2], rate: st[3], closed: st[4] } : null };
  });
  const claims = claimRows(entries);
  return { ...claims, loading: reads.isLoading, weeks, refetch: () => { void reads.refetch(); } };
}

/** Claims the given finished weeks in one transaction. */
export function useClaimConversion() {
  const publicClient = usePublicClient({ chainId: 42220 });
  const { writeContractAsync } = useWriteContract();
  const { authType } = useAuth();
  const { signer } = useSigner();
  const [status, setStatus] = useState<ConvertStatus>("idle");
  const [error, setError] = useState<string | null>(null);

  const claim = async (weeks: bigint[], from?: `0x${string}`): Promise<boolean> => {
    if (!CONTRACT_DEPLOYED || weeks.length === 0) return false;
    setError(null);
    setStatus("signing");
    try {
      await sendConversionCall(publicClient, writeContractAsync, authType, signer, { functionName: "claimConversion", args: [weeks] }, from, () => setStatus("confirming"));
      setStatus("done");
      window.dispatchEvent(new Event("xpConversionChanged"));
      return true;
    } catch (e) {
      if (isWalletRefusal(e)) { setStatus("idle"); return false; }
      setStatus("error");
      setError("The claim didn't go through. Try again in a moment.");
      return false;
    }
  };

  const reset = () => { setStatus("idle"); setError(null); };
  return { status, error, claim, reset };
}
