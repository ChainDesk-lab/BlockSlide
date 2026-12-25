// Reads and converts XP for the profile card. Reads are only made while the flag is on (see xpConversion.ts).
import { useState } from "react";
import { parseAbi, type Abi } from "viem";
import { encodeFunctionData, toHex } from "viem";
import { usePublicClient, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { useAuth } from "../auth/AuthContext";
import { useSigner } from "./useSigner";
import { GAME2048_ADDRESS, IDENTITY_ADDRESS, CONTRACT_DEPLOYED } from "../lib/constants";
import { currentWeek, type ConversionParams, type WeekState } from "../lib/xpConversion";

export const XP_CONVERSION_ABI = parseAbi([
  "function spendableXp(address) view returns (uint256)",
  "function conversionParams() view returns (uint256 pool, uint256 ceiling, uint256 minXp, uint256 capXp)",
  "function conversionWeeks(uint256) view returns (uint256 pool, uint256 totalXp, uint256 ceiling, uint256 rate, bool closed)",
  "function personConvertedXp(uint256, address) view returns (uint256)",
  "function convertXp(uint256 amount)",
  "function IMPLEMENTATION_VERSION() view returns (uint256)",
]);

const IDENTITY_ROOT_ABI = parseAbi(["function getWhitelistedRoot(address user) view returns (address)"]);

export type ConvertStatus = "idle" | "signing" | "confirming" | "done" | "error";

export interface XpConversionData {
  spendableXp: bigint | null;
  params: ConversionParams | null;
  week: WeekState | null;
  personConvertedXp: bigint;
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
    ],
    query: { enabled: enabled && live, refetchInterval: 60_000, staleTime: 15_000 },
  });
  const d = reads.data;
  const ok = (i: number) => d?.[i]?.status === "success" ? d[i].result : undefined;
  const p = ok(1) as readonly [bigint, bigint, bigint, bigint] | undefined;
  const w = ok(2) as readonly [bigint, bigint, bigint, bigint, boolean] | undefined;
  const spendable = ok(0) as bigint | undefined;
  return {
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
      let hash: `0x${string}`;
      if (authType !== "magic") {
        hash = await writeContractAsync({
          address: GAME2048_ADDRESS,
          abi: XP_CONVERSION_ABI,
          functionName: "convertXp",
          args: [amount],
        } as never);
      } else {
        // Email wallets sign through Magic's provider, the same way the daily claim does.
        if (!signer || !publicClient || !from) throw new Error("Your wallet is still connecting. Try again in a moment.");
        const data = encodeFunctionData({ abi: XP_CONVERSION_ABI, functionName: "convertXp", args: [amount] });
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
      setStatus("confirming");
      if (publicClient) await publicClient.waitForTransactionReceipt({ hash });
      setStatus("done");
      window.dispatchEvent(new Event("xpConversionChanged"));
      return true;
    } catch (e) {
      const msg = (e as Error)?.message ?? "";
      // The wallet's own "no" is not an error; anything else gets the plain line.
      if (/user rejected|user denied|rejected the request/i.test(msg)) {
        setStatus("idle");
        return false;
      }
      setStatus("error");
      setError("The conversion didn't go through. Check your XP, then try again.");
      return false;
    }
  };

  const reset = () => { setStatus("idle"); setError(null); };
  return { status, error, convert, reset };
}
