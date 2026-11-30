import { useQuery, useQueryClient } from "@tanstack/react-query";
import { combinedGamesStarted, localGamesStarted } from "../lib/verificationGate";

const SUBGRAPH_URL = process.env.NEXT_PUBLIC_SUBGRAPH_URL ?? "";

/** The longest New Game waits for the subgraph. After this the read is aborted and the count is unknown. */
export const GAMES_STARTED_TIMEOUT_MS = 3_000;

/**
 * Sessions the subgraph has seen this wallet start (gamesStarted, or gamesPlayed if that field is
 * missing). Null means unknown: an HTTP or network error, or no answer within timeoutMs, when the
 * request is aborted. Never throws, and always settles within about timeoutMs.
 */
export async function fetchGamesStarted(
  address: string,
  url = SUBGRAPH_URL,
  timeoutMs = GAMES_STARTED_TIMEOUT_MS,
): Promise<number | null> {
  if (!url) return null;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // One deadline for the whole read, fallback request included. It settles even if a fetch
  // implementation ignores the abort.
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  const read = async (): Promise<number | null> => {
    const id = address.toLowerCase();
    for (const field of ["gamesStarted", "gamesPlayed"]) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: `{ players(where: { id: "${id}" }, first: 1) { ${field} } }` }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { data?: { players?: Record<string, number>[] }; errors?: unknown };
      if (json.errors) continue; // field not on this deployment: try the next one
      const row = json.data?.players?.[0];
      return row ? Number(row[field]) || 0 : 0; // no Player entity yet means no games yet
    }
    return null;
  };
  try {
    return await Promise.race([read().catch(() => null), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How many games this wallet has started, for the verification gate: the higher of the subgraph's
 * count and this device's (see combinedGamesStarted). Null while unknown. `refresh` re-reads both,
 * waiting at most GAMES_STARTED_TIMEOUT_MS for the subgraph, and returns the new count.
 */
export function useGamesStarted(address: string | undefined) {
  const queryClient = useQueryClient();
  const id = address?.toLowerCase();
  const queryKey = ["games-started", id];
  const { data: subgraph = null } = useQuery({
    queryKey,
    enabled: !!id && !!SUBGRAPH_URL,
    queryFn: () => fetchGamesStarted(id!),
    staleTime: 15_000,
    retry: false, // fetchGamesStarted never throws: a failed read is already "unknown"
  });
  const refresh = async (): Promise<number | null> => {
    if (!id) return null;
    let fresh: number | null = null;
    if (SUBGRAPH_URL) {
      // Read directly rather than through refetch(): react-query pauses queries while the browser
      // reports offline, which would leave New Game waiting.
      fresh = await fetchGamesStarted(id);
      queryClient.setQueryData(queryKey, fresh);
    }
    return combinedGamesStarted(fresh, localGamesStarted(id));
  };
  return { gamesStarted: combinedGamesStarted(subgraph, localGamesStarted(id)), refresh };
}
