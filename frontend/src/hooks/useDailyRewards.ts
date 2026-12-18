import { useEffect, useState } from "react";
import { parseEventLogs } from "viem";
import { useReadContract, usePublicClient } from "wagmi";
import { GAME2048_ABI } from "../lib/abi";
import { CONTRACT_DEPLOYED, GAME2048_ADDRESS, TARGET_CHAIN } from "../lib/constants";
import { DAILY_REWARD_ABI, toDailyView, streakView, type DailyView, type StreakView } from "../lib/dailyReward";

/** Today's daily reward progress for `address`, read from the chain. Null while loading or if unavailable. */
export function useDailyProgress(address: `0x${string}` | undefined) {
  const enabled = !!address && CONTRACT_DEPLOYED;
  const q = useReadContract({
    address: GAME2048_ADDRESS,
    abi: DAILY_REWARD_ABI,
    functionName: "dailyProgress",
    args: address ? [address] : undefined,
    query: { enabled, retry: 2, retryDelay: 3000, staleTime: 10_000 },
  });
  useEffect(() => {
    const refetch = () => { void q.refetch(); };
    window.addEventListener("scoreSubmitted", refetch);
    return () => window.removeEventListener("scoreSubmitted", refetch);
  }, [q.refetch]); // eslint-disable-line react-hooks/exhaustive-deps
  const view: DailyView | null = q.data ? toDailyView(q.data as never) : null;
  return { daily: view, error: q.isError };
}

/** The on-chain streak. `active` is false once more than 48 hours have passed since the last play. */
export function useStreak(address: `0x${string}` | undefined): StreakView | null {
  const enabled = !!address && CONTRACT_DEPLOYED;
  const streak = useReadContract({
    address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "streakCount",
    args: address ? [address] : undefined, query: { enabled, staleTime: 10_000 },
  });
  const last = useReadContract({
    address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "lastPlayTimestamp",
    args: address ? [address] : undefined, query: { enabled, staleTime: 10_000 },
  });
  useEffect(() => {
    const refetch = () => { void streak.refetch(); void last.refetch(); };
    window.addEventListener("scoreSubmitted", refetch);
    return () => window.removeEventListener("scoreSubmitted", refetch);
  }, [streak.refetch, last.refetch]); // eslint-disable-line react-hooks/exhaustive-deps
  if (streak.data === undefined || last.data === undefined) return null;
  return streakView(streak.data as bigint, last.data as bigint, Math.floor(Date.now() / 1000));
}

export type SubmitReward =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "paid"; rewardG: number }
  | { status: "none" };

/**
 * Reads the submit receipt for `txHash` and reports whether this submit paid the daily reward to `address`.
 * Read-only: it doesn't send or change anything. Uses the receipt logs from the chain.
 */
export function useSubmitReward(txHash: `0x${string}` | null, address: `0x${string}` | undefined): SubmitReward {
  const publicClient = usePublicClient({ chainId: TARGET_CHAIN.id });
  const [result, setResult] = useState<SubmitReward>({ status: "idle" });

  useEffect(() => {
    if (!txHash || !publicClient || !address) { setResult({ status: "idle" }); return; }
    let cancelled = false;
    setResult({ status: "checking" });
    (async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
          const events = parseEventLogs({ abi: DAILY_REWARD_ABI, eventName: "DailyRewardPaid", logs: receipt.logs });
          const mine = events.filter((e) => e.args.player.toLowerCase() === address.toLowerCase());
          const total = mine.reduce((s, e) => s + e.args.amount, 0n);
          if (!cancelled) setResult(mine.length ? { status: "paid", rewardG: Number(total / 10n ** 18n) } : { status: "none" });
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      if (!cancelled) setResult({ status: "none" });
    })();
    return () => { cancelled = true; };
  }, [txHash, publicClient, address]);

  return result;
}

/** The player's on-chain best score (bestScore), or undefined while loading. */
export function useBestScore(address: `0x${string}` | undefined): bigint | undefined {
  const q = useReadContract({
    address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "bestScore",
    args: address ? [address] : undefined, query: { enabled: !!address && CONTRACT_DEPLOYED, staleTime: 10_000 },
  });
  useEffect(() => {
    const refetch = () => { void q.refetch(); };
    window.addEventListener("scoreSubmitted", refetch);
    return () => window.removeEventListener("scoreSubmitted", refetch);
  }, [q.refetch]); // eslint-disable-line react-hooks/exhaustive-deps
  return q.data as bigint | undefined;
}
