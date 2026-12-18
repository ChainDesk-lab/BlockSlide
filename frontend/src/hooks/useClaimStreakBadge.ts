import { useState } from "react";
import { encodeFunctionData, toHex, type Abi } from "viem";
import { useWriteContract } from "wagmi";
import { STREAK_BADGES_ADDRESS } from "../lib/constants";
import { claimErrorCopy } from "../lib/rewardsV8";
import { useContractPublicClient } from "./useContractData";
import { useAuth } from "../auth/AuthContext";
import { useSigner } from "./useSigner";
import { STREAK_BADGES_ABI } from "./useStreakBadges";
import type { StreakTier } from "../lib/streakBadges";

export type BadgeClaimStatus = "idle" | "signing" | "claiming" | "claimed" | "error";

/**
 * Claims one streak badge: one transaction, mints a soulbound badge for the tier. Email (Magic) accounts sign through
 * the game signer with no prompt; wallet accounts confirm in the wallet. The same send path as the daily reward claim.
 * Does nothing while STREAK_BADGES_ADDRESS is null.
 */
export function useClaimStreakBadge() {
  const publicClient = useContractPublicClient();
  const { writeContractAsync } = useWriteContract();
  const { authType } = useAuth();
  const { signer } = useSigner();
  const [status, setStatus] = useState<BadgeClaimStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState(false);
  const [tier, setTier] = useState<StreakTier | null>(null);

  const claim = async (address: `0x${string}`, badgeTier: StreakTier): Promise<boolean> => {
    if (!STREAK_BADGES_ADDRESS) return false;
    setError(null);
    setVerify(false);
    setTier(badgeTier);
    setStatus(authType === "magic" ? "claiming" : "signing");
    try {
      let hash: `0x${string}`;
      if (authType !== "magic") {
        hash = await writeContractAsync({
          address: STREAK_BADGES_ADDRESS, abi: STREAK_BADGES_ABI as Abi, functionName: "claim", args: [BigInt(badgeTier)],
        } as never);
      } else {
        if (!signer || !publicClient) throw new Error("Your wallet is still connecting. Please wait a moment and try again.");
        const data = encodeFunctionData({ abi: STREAK_BADGES_ABI as Abi, functionName: "claim", args: [BigInt(badgeTier)] } as never);
        const [gas, gasPrice] = await Promise.all([
          publicClient.estimateGas({ account: address, to: STREAK_BADGES_ADDRESS, data }),
          publicClient.getGasPrice(),
        ]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        hash = (await (signer as any).request({
          method: "eth_sendTransaction",
          params: [{ from: address, to: STREAK_BADGES_ADDRESS, data, gas: toHex((gas * 12n) / 10n), gasPrice: toHex((gasPrice * 12n) / 10n) }],
        })) as `0x${string}`;
      }
      setStatus("claiming");
      if (!publicClient) throw new Error("Network unavailable");
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (receipt.status === "reverted") throw new Error("reverted");
      setStatus("claimed");
      window.dispatchEvent(new Event("streakBadgesChanged"));
      return true;
    } catch (e) {
      setStatus("error");
      const copy = claimErrorCopy((e as Error).message ?? "");
      setError(copy.text);
      setVerify(!!copy.verify);
      return false;
    }
  };

  return { claim, status, error, verify, tier, reset: () => { setStatus("idle"); setError(null); setVerify(false); setTier(null); } };
}
