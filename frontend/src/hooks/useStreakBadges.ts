import { useEffect, useMemo } from "react";
import { parseAbi } from "viem";
import { useReadContracts } from "wagmi";
import { STREAK_BADGES_ADDRESS } from "../lib/constants";
import { STREAK_TIERS, claimedTiers } from "../lib/streakBadges";

export const STREAK_BADGES_ABI = parseAbi([
  "function balanceOf(address account, uint256 id) view returns (uint256)",
  "function claim(uint256 tier)",
  "function isClaimable(address player, uint256 tier) view returns (bool)",
]);

/**
 * Which streak tiers the wallet already holds, read from BlockSlideStreakBadges. Disabled (empty, no reads) while the
 * contract address is null, so nothing reaches the chain before the badges are deployed.
 */
export function useStreakBadges(address: `0x${string}` | undefined) {
  const enabled = !!address && STREAK_BADGES_ADDRESS !== null;
  const reads = useReadContracts({
    contracts: STREAK_TIERS.map((tier) => ({
      address: STREAK_BADGES_ADDRESS ?? undefined,
      abi: STREAK_BADGES_ABI,
      functionName: "balanceOf" as const,
      args: [address ?? "0x0000000000000000000000000000000000000000", BigInt(tier)] as const,
    })),
    query: { enabled, staleTime: 10_000 },
  });
  const claimed = useMemo(() => {
    if (!reads.data) return new Set<number>();
    return claimedTiers(STREAK_TIERS.map((tier, i) => ({
      tier,
      held: reads.data![i]?.status === "success" && (reads.data![i].result as bigint) > 0n,
    })));
  }, [reads.data]);
  // A claim elsewhere in the app (the game-over prompt, the profile) refreshes what is held.
  useEffect(() => {
    if (!enabled) return;
    const refetch = () => { void reads.refetch(); };
    window.addEventListener("streakBadgesChanged", refetch);
    return () => window.removeEventListener("streakBadgesChanged", refetch);
  }, [enabled, reads.refetch]);
  return { enabled, loading: enabled && reads.isLoading, claimed, refetch: reads.refetch };
}
