import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { GAME2048_ABI } from "../lib/abi";
import { CONTRACT_DEPLOYED, GAME2048_ADDRESS, TARGET_CHAIN } from "../lib/constants";
import { blockRanges, dayStartSecs, firstBlockAtOrAfter, mergeGameLogs, type TodayGame } from "../lib/journeyToday";

/** How far back from the head the first block of today is searched: about 4 days at 1-second blocks. */
const SEARCH_BLOCKS = 350_000n;

/** Each range is read this many times and merged, as the bounty activity scan does: a public RPC can drop a log. */
const REPEATS = 2;
/** Blocks per eth_getLogs call (public Celo RPCs cap the range), and how many ranges run at once. */
const CHUNK = 5_000n;
const PARALLEL = 4;

/** The first block of each contract day, once found. A day's start never moves, so it's cached for the session. */
const dayStartBlock = new Map<number, bigint>();

/** Games seen so far per wallet and day, kept across refetches so a later read can't drop a game. */
const seenGames = new Map<string, Map<string, number>>();
/** The last block fully read per wallet and day, so a refetch reads only the blocks since. */
const scannedTo = new Map<string, bigint>();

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
      // Any failed read rejects the query, so the last full list stays on screen rather than a partial one.
      const cacheKey = `${address.toLowerCase()}:${day}`;
      const head = await publicClient.getBlockNumber();
      const seen = seenGames.get(cacheKey) ?? new Map<string, number>();
      // Stored before the reads: a batch that fails after earlier batches merged keeps those games, and scannedTo matches them.
      seenGames.set(cacheKey, seen);
      const start = scannedTo.get(cacheKey) ?? from - 1n;
      const ranges = blockRanges(start + 1n, head, CHUNK);
      for (let i = 0; i < ranges.length; i += PARALLEL) {
        const batch = ranges.slice(i, i + PARALLEL);
        const reads = await Promise.all(batch.map(([a, b]) => Promise.all(
          Array.from({ length: REPEATS }, () =>
            publicClient.getContractEvents({
              address: GAME2048_ADDRESS,
              abi: GAME2048_ABI,
              eventName: "ScoreSubmitted",
              args: { player: address },
              fromBlock: a,
              toBlock: b,
            }),
          ),
        )));
        // Only a batch that read fully is merged and counted as scanned.
        mergeGameLogs(seen, reads.flat(2).map((l) => ({
          transactionHash: l.transactionHash,
          logIndex: l.logIndex,
          score: Number(l.args.score ?? 0),
        })));
        scannedTo.set(cacheKey, batch[batch.length - 1][1]);
      }
      return [...seen.values()].map((score) => ({ score }));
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
