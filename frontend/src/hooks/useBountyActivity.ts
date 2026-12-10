import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PublicCategories } from "../lib/bountyCategories";
import type { GdPrice } from "../lib/gdPrice";

/**
 * A bounty's categories (Shoppers, Daily players, daily leaderboard) from /api/bounties/activity.
 * Refreshes every 30 s while live, and just after each daily reset so the boards roll over without a reload.
 */
export function useBountyActivity(id: string | null, enabled: boolean) {
  const queryClient = useQueryClient();
  const key = ["bounty-activity", id];
  const query = useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async (): Promise<PublicCategories> => {
      const res = await fetch(`/api/bounties/activity?id=${encodeURIComponent(id ?? "")}`);
      if (!res.ok) throw new Error(`Bounty activity API returned ${res.status}`);
      return (await res.json()) as PublicCategories;
    },
    refetchInterval: (q) => (q.state.data?.status === "live" ? 30_000 : false),
    staleTime: 15_000,
    retry: 1,
  });
  const next = query.data?.nextResetAt ? Date.parse(query.data.nextResetAt) : null;
  useEffect(() => {
    if (!next || next <= Date.now()) return;
    const t = setTimeout(() => queryClient.invalidateQueries({ queryKey: ["bounty-activity", id] }), Math.min(next - Date.now() + 3_000, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [next, id, queryClient]);
  return query;
}

/** Today's G$ price in dollars (CoinMarketCap via /api/gd-price); null when not available. */
export function useGdPrice() {
  return useQuery({
    queryKey: ["gd-price"],
    queryFn: async (): Promise<GdPrice | null> => {
      const res = await fetch("/api/gd-price");
      if (!res.ok) return null;
      return (await res.json()) as GdPrice;
    },
    staleTime: 10 * 60_000,
    refetchInterval: 10 * 60_000,
    retry: false,
  });
}
