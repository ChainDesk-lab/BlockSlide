import { useEffect, useState } from "react";
import type { TxSummary } from "../lib/txcount/engine";

export interface OnchainTxFeed extends TxSummary {
  complete: boolean;
  endpointsDone: number;
  endpointCount: number;
  headBlock: number | null;
  updatedAt: number | null;
  error: { code: string; message: string } | null;
}

const POLL_MS = 60_000;
const FETCH_TIMEOUT_MS = 130_000;

/** Onchain transaction count from /api/txcount. Polls slowly; the server limits its own refreshes. */
export function useOnchainTx(): { data: OnchainTxFeed | null; error: boolean } {
  const [data, setData] = useState<OnchainTxFeed | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/txcount", { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as OnchainTxFeed;
        if (alive) { setData(json); setError(false); }
      } catch {
        if (alive) setError(true);
      }
    };
    void load();
    const id = setInterval(load, POLL_MS);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return { data, error };
}
