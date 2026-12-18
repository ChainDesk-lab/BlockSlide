import { useState } from "react";
import { encodeFunctionData, parseEventLogs, toHex, type Abi } from "viem";
import { useWriteContract } from "wagmi";
import { CONTRACT_DEPLOYED, GAME2048_ADDRESS } from "../lib/constants";
import { DAILY_REWARD_V8_ABI, claimErrorCopy } from "../lib/rewardsV8";
import { useContractPublicClient } from "./useContractData";
import { useAuth } from "../auth/AuthContext";
import { useSigner } from "./useSigner";
import {
  CONFIRM_CAP_MS,
  STILL_CONFIRMING_TITLE,
  clearPending,
  errorCodeFor,
  isNothingToClaim,
  loadPending,
  recoveryClient,
  revertNameOf,
  savePending,
  settle,
  waitForReceiptCapped,
  type PendingTx,
} from "../lib/submitRecovery";
import { APP_VERSION, reportClientError } from "../lib/clientError";

export type ClaimStatus = "idle" | "signing" | "claiming" | "claimed" | "error";

export { claimErrorCopy };

/**
 * Claims every waiting daily reward with claimDailyRewards(). Email (Magic) accounts sign through the game
 * signer with no prompt; wallet accounts confirm in the wallet. The same send path as the shop.
 *
 * A claim that was sent is recorded, and the chain settles it before anything is sent again. A second tap
 * that reverts with NothingToClaim means the first claim already paid out, so it counts as claimed.
 */
export function useClaimDailyRewards() {
  const publicClient = useContractPublicClient();
  const { writeContractAsync } = useWriteContract();
  const { authType } = useAuth();
  const { signer } = useSigner();
  const [status, setStatus] = useState<ClaimStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [verify, setVerify] = useState(false);
  const [claimed, setClaimed] = useState<{ count: number; amountG: number } | null>(null);

  const claim = async (address: `0x${string}`): Promise<void> => {
    if (!CONTRACT_DEPLOYED) return;
    setError(null);
    setErrorCode(null);
    setVerify(false);
    setClaimed(null);
    const walletType = authType === "magic" ? "magic" : "wallet";

    // A claim sent earlier is settled from the chain first, so a retry never pays twice.
    const earlier = loadPending("claim", address);
    if (earlier) {
      const settled = await settle(recoveryClient(), address, earlier, null, Date.now() - earlier.sentAt);
      if (settled.verdict === "saved") {
        clearPending("claim", address);
        setStatus("claimed");
        window.dispatchEvent(new Event("dailyRewardsChanged"));
        return;
      }
      if (settled.verdict === "unconfirmed") {
        setStatus("error");
        setError(STILL_CONFIRMING_TITLE);
        setErrorCode("RCP-PENDING");
        return;
      }
      clearPending("claim", address);
    }

    setStatus(authType === "magic" ? "claiming" : "signing");
    let stage: "claim" | "receipt" = "claim";
    try {
      let hash: `0x${string}`;
      if (authType !== "magic") {
        hash = await writeContractAsync({ address: GAME2048_ADDRESS, abi: DAILY_REWARD_V8_ABI as Abi, functionName: "claimDailyRewards" } as never);
      } else {
        if (!signer || !publicClient) throw new Error("Your wallet is still connecting. Please wait a moment and try again.");
        const data = encodeFunctionData({ abi: DAILY_REWARD_V8_ABI as Abi, functionName: "claimDailyRewards" } as never);
        const [gas, gasPrice] = await Promise.all([
          publicClient.estimateGas({ account: address, to: GAME2048_ADDRESS, data }),
          publicClient.getGasPrice(),
        ]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        hash = (await (signer as any).request({
          method: "eth_sendTransaction",
          params: [{ from: address, to: GAME2048_ADDRESS, data, gas: toHex((gas * 12n) / 10n), gasPrice: toHex((gasPrice * 12n) / 10n) }],
        })) as `0x${string}`;
      }
      const pending: PendingTx = { kind: "claim", hash, sentAt: Date.now(), fromBlock: null };
      savePending(address, pending);
      setStatus("claiming");
      if (!publicClient) throw new Error("Network unavailable");

      stage = "receipt";
      const known = await waitForReceiptCapped(publicClient, hash, CONFIRM_CAP_MS);
      const settled = await settle(recoveryClient(), address, pending, known, 0);
      if (settled.verdict === "unconfirmed") {
        setStatus("error");
        setError(STILL_CONFIRMING_TITLE);
        setErrorCode("RCP-PENDING");
        return;
      }
      if (settled.verdict === "reverted") {
        clearPending("claim", address);
        if (settled.reason === "NothingToClaim") {
          setStatus("claimed");
          window.dispatchEvent(new Event("dailyRewardsChanged"));
          return;
        }
        throw Object.assign(new Error("reverted"), { settledReason: settled.reason });
      }

      clearPending("claim", address);
      // Amounts come from the receipt when we have it; a claim recovered from the chain shows as claimed.
      const receipt = known === "success" ? await publicClient.getTransactionReceipt({ hash }).catch(() => null) : null;
      if (receipt) {
        const events = parseEventLogs({ abi: DAILY_REWARD_V8_ABI, eventName: "DailyRewardsClaimed", logs: receipt.logs })
          .filter((e) => e.args.player.toLowerCase() === address.toLowerCase());
        const count = events.reduce((s, e) => s + Number(e.args.count), 0);
        const amount = events.reduce((s, e) => s + e.args.amount, 0n);
        setClaimed({ count, amountG: Number(amount / 10n ** 18n) });
      }
      setStatus("claimed");
      window.dispatchEvent(new Event("dailyRewardsChanged"));
    } catch (e) {
      if (isNothingToClaim(e)) {
        clearPending("claim", address);
        setStatus("claimed");
        window.dispatchEvent(new Event("dailyRewardsChanged"));
        return;
      }
      const err = e as Error & { settledReason?: string | null };
      const code = errorCodeFor(stage, e);
      setStatus("error");
      const copy = claimErrorCopy(err.message ?? "");
      setError(copy.text);
      setErrorCode(code);
      setVerify(!!copy.verify);
      reportClientError({ code, stage, errorName: err.name || "Error", revertReason: err.settledReason ?? revertNameOf(e), walletType, appVersion: APP_VERSION });
    }
  };

  return {
    claim,
    status,
    error,
    errorCode,
    verify,
    claimed,
    reset: () => { setStatus("idle"); setError(null); setErrorCode(null); setVerify(false); },
  };
}
