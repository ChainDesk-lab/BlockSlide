import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PublicCategories } from "../lib/bountyCategories";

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
