import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { erc20Abi } from "viem";
import type { LedgerFeed } from "../lib/ledger/feed";
import type { LedgerRead } from "../lib/ledger/display";
import { G_DOLLAR_ADDRESS } from "../lib/constants";
import { useContractPublicClient } from "./useContractData";

/** G$ earned, spent and withdrawn from /api/ledger: totals, weekly series, and one player's figures if `address` is given. */
export function useGLedger(address?: string | null): LedgerRead {
  const wallet = address?.toLowerCase() ?? null;
  const q = useQuery({
    queryKey: ["g-ledger", wallet],
    queryFn: async (): Promise<LedgerFeed> => {
      const res = await fetch(wallet ? `/api/ledger?address=${wallet}` : "/api/ledger", { cache: "no-store" });
      if (!res.ok) throw new Error(`ledger ${res.status}`);
      return (await res.json()) as LedgerFeed;
    },
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 2,
  });
  if (q.data) return { state: "ok", feed: q.data };
  return q.isError ? { state: "unavailable" } : { state: "loading" };
}

/** A wallet's G$ balance, read live from Celo (every 30 s, and after a send, claim or purchase). */
export function useLiveGBalance(address?: string | null) {
  const publicClient = useContractPublicClient();
  const queryClient = useQueryClient();
  const wallet = address?.toLowerCase() ?? null;
  const q = useQuery({
    queryKey: ["g-balance-live", wallet],
    enabled: !!wallet,
    queryFn: () => publicClient.readContract({ address: G_DOLLAR_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [wallet as `0x${string}`] }),
    refetchInterval: 30_000,
    retry: 2,
  });
  useEffect(() => {
    const onChange = () => queryClient.invalidateQueries({ queryKey: ["g-balance-live", wallet] });
    window.addEventListener("gdBalanceChanged", onChange);
    return () => window.removeEventListener("gdBalanceChanged", onChange);
  }, [queryClient, wallet]);
  return { wei: q.data ?? null, loading: q.isLoading && !!wallet, error: q.isError };
}
