import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { GAME2048_ABI } from "../lib/abi";
import { CONTRACT_DEPLOYED, GAME2048_ADDRESS, TARGET_CHAIN } from "../lib/constants";
import { dayStartSecs, firstBlockAtOrAfter, type TodayGame } from "../lib/journeyToday";

/** How far back from the head the first block of today is searched: about 4 days at 1-second blocks. */
const SEARCH_BLOCKS = 350_000n;

/** The first block of each contract day, once found. A day's start never moves, so it's cached for the session. */
const dayStartBlock = new Map<number, bigint>();

/**
 * Every game this wallet submitted today (ScoreSubmitted logs from the first block of the contract day). The
 * chain's own count is dailyProgress.gamesToday; this list is what the map explains. Null while loading or
 * if the chain can't be read. Refetched after a submit and after a claim.
 */
export function useTodayGames(address: `0x${string}` | undefined, day: number | undefined): { games: TodayGame[] | null; refetch: () => void } {
  const publicClient = usePublicClient({ chainId: TARGET_CHAIN.id });
  const queryClient = useQueryClient();
  const enabled = !!address && day !== undefined && CONTRACT_DEPLOYED && !!publicClient;
  const key = ["journey-today", address?.toLowerCase(), day] as const;

  const q = useQuery({
    queryKey: key,
    enabled,
    staleTime: 0,
    queryFn: async (): Promise<TodayGame[]> => {
      if (!publicClient || !address || day === undefined) return [];
      let from = dayStartBlock.get(day);
      if (from === undefined) {
        const head = await publicClient.getBlockNumber();
        const lo = head > SEARCH_BLOCKS ? head - SEARCH_BLOCKS : 0n;
        const found = await firstBlockAtOrAfter(dayStartSecs(day), lo, head, async (n) => Number((await publicClient.getBlock({ blockNumber: n })).timestamp));
        if (found === null) return []; // no block yet today
        from = found;
        dayStartBlock.set(day, from);
      }
      const logs = await publicClient.getContractEvents({
        address: GAME2048_ADDRESS,
        abi: GAME2048_ABI,
        eventName: "ScoreSubmitted",
        args: { player: address },
        fromBlock: from,
        toBlock: "latest",
      });
      return logs.map((l) => ({ score: Number(l.args.score ?? 0) }));
    },
  });

  // A submit or a claim changes what's on the map: re-read at once, not on the next poll.
  useEffect(() => {
    const refetch = () => { void queryClient.invalidateQueries({ queryKey: key }); };
    window.addEventListener("scoreSubmitted", refetch);
    window.addEventListener("dailyRewardsChanged", refetch);
    return () => {
      window.removeEventListener("scoreSubmitted", refetch);
      window.removeEventListener("dailyRewardsChanged", refetch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, address, day]);

  return { games: enabled && q.data ? q.data : null, refetch: () => { void q.refetch(); } };
}
