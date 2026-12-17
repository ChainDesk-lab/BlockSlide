import { useReadContract } from "wagmi";
import { GAME2048_ADDRESS } from "../lib/constants";
import { GAME2048_MERGED_ABI } from "../lib/abiMerged";
import { dailyProgressView, type DailyProgressRaw, type DailyProgressView } from "../lib/dailyRewardProgress";

/**
 * Today's daily-reward progress for `address` (contract V7). Refreshes every 20 s while mounted, and the
 * screen refetches it after each submitted game. Null while loading, or before the upgrade (the call reverts).
 */
export function useDailyProgress(address: string | undefined): { view: DailyProgressView | null; isLoading: boolean; refetch: () => void } {
  const q = useReadContract({
    address: GAME2048_ADDRESS,
    abi: GAME2048_MERGED_ABI,
    functionName: "dailyProgress",
    args: address ? [address as `0x${string}`] : undefined,
    // Before the V7 upgrade the call reverts (no such function). Don't retry it: the widget just stays hidden.
    query: { enabled: !!address, refetchInterval: 20_000, retry: false },
  });
  const raw = q.data as DailyProgressRaw | undefined;
  return {
    view: raw ? dailyProgressView(raw) : null,
    isLoading: q.isLoading,
    refetch: () => { void q.refetch(); },
  };
}
