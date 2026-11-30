import { useQuery } from "@tanstack/react-query";

export interface PrizeFeed {
  complete: boolean;
  onChain: { totalWei: string; transfers: number; winners: number };
  wallet?: { address: string; totalWei: string };
  offChain: { usd: number };
}

/** Whole G$ with two decimals, from a wei decimal string. */
export const weiToG = (wei: string): number => Number(BigInt(wei) / 10n ** 16n) / 100;

/**
 * Bounty prizes from /api/prizes, optionally with one wallet's share. `data` stays undefined
 * until a complete read has arrived, so a partial total is never shown as the real one.
 */
export function usePrizePayouts(address?: string | null) {
  const wallet = address?.toLowerCase() ?? null;
  const q = useQuery({
    queryKey: ["prize-payouts", wallet],
    queryFn: async (): Promise<PrizeFeed> => {
      const res = await fetch(wallet ? `/api/prizes?address=${wallet}` : "/api/prizes", { cache: "no-store" });
      if (!res.ok) throw new Error(`prizes ${res.status}`);
      return (await res.json()) as PrizeFeed;
    },
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 2,
  });
  const complete = q.data?.complete === true ? q.data : undefined;
  return { data: complete, loading: q.isLoading || (!!q.data && !q.data.complete && !q.isError), unavailable: q.isError || (!!q.data && !q.data.complete && !q.isFetching) };
}
