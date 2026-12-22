import { useQuery } from "@tanstack/react-query";
import type { ProfileRewards } from "../lib/profileRewards";

/** A wallet's paid campaign rewards for its profile (GET /api/profile/rewards). Disabled without an address. */
export function useProfileRewards(address: string | null) {
  const who = address ? address.toLowerCase() : null;
  return useQuery<ProfileRewards>({
    queryKey: ["profile-rewards", who],
    enabled: !!who,
    staleTime: 60_000,
    retry: 1,
    queryFn: async () => {
      const res = await fetch(`/api/profile/rewards?address=${encodeURIComponent(who as string)}`);
      if (!res.ok) throw new Error(`rewards ${res.status}`);
      return (await res.json()) as ProfileRewards;
    },
  });
}
