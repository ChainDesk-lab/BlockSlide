import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { GAME2048_ABI } from "../lib/abi";
import { CONTRACT_DEPLOYED, GAME2048_ADDRESS } from "../lib/constants";
import { podiumCount } from "../lib/journeyPodiums";

const SUBGRAPH_URL = process.env.NEXT_PUBLIC_SUBGRAPH_URL ?? "";

/**
 * Lifetime games this wallet has submitted, from the subgraph (gamesPlayed counts ScoreSubmitted). Null when the
 * subgraph isn't configured or can't be read: the map then shows a dash, not a guess.
 */
export async function fetchGamesPlayed(address: string, url = SUBGRAPH_URL): Promise<number | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: `{ players(where: { id: "${address.toLowerCase()}" }, first: 1) { gamesPlayed } }` }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { players?: { gamesPlayed: number }[] }; errors?: unknown };
    if (json.errors) return null;
    return Number(json.data?.players?.[0]?.gamesPlayed ?? 0);
  } catch {
    return null;
  }
}

export interface JourneyTotals {
  gamesPlayed: number | null;
  bestScore: number | null;
  bestTile: number | null;
  xp: number | null;
  /** Places won across the bounties in config (confirmedWinners). Null without a wallet. */
  podiums: number | null;
}

/** The wallet's lifetime numbers from Celo (best score, best tile, XP) and the subgraph (games played). */
export function useJourneyTotals(address: `0x${string}` | undefined): JourneyTotals {
  const enabled = !!address && CONTRACT_DEPLOYED;
  const queryClient = useQueryClient();
  const best = useReadContract({ address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "bestScore", args: address ? [address] : undefined, query: { enabled, staleTime: 5_000 } });
  const tile = useReadContract({ address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "bestTile", args: address ? [address] : undefined, query: { enabled, staleTime: 5_000 } });
  const xp = useReadContract({ address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "xp", args: address ? [address] : undefined, query: { enabled, staleTime: 5_000 } });
  const played = useQuery({
    queryKey: ["journey-games-played", address?.toLowerCase()],
    queryFn: () => fetchGamesPlayed(address as string),
    enabled: !!address && !!SUBGRAPH_URL,
    staleTime: 0,
  });

  useEffect(() => {
    const refetch = () => {
      void best.refetch(); void tile.refetch(); void xp.refetch();
      void queryClient.invalidateQueries({ queryKey: ["journey-games-played", address?.toLowerCase()] });
    };
    window.addEventListener("scoreSubmitted", refetch);
    window.addEventListener("dailyRewardsChanged", refetch);
    return () => {
      window.removeEventListener("scoreSubmitted", refetch);
      window.removeEventListener("dailyRewardsChanged", refetch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, address, best.refetch, tile.refetch, xp.refetch]);

  const num = (v: unknown) => (v === undefined || v === null ? null : Number(v as bigint));
  return {
    gamesPlayed: played.data ?? null,
    bestScore: enabled ? num(best.data) : null,
    bestTile: enabled ? num(tile.data) : null,
    xp: enabled ? num(xp.data) : null,
    podiums: address ? podiumCount(address) : null,
  };
}
