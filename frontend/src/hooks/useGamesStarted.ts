import { useQuery } from "@tanstack/react-query";

const SUBGRAPH_URL = process.env.NEXT_PUBLIC_SUBGRAPH_URL ?? "";

/** Sessions the subgraph has seen this wallet start (gamesStarted, or gamesPlayed if that field is missing). */
export async function fetchGamesStarted(address: string, url = SUBGRAPH_URL): Promise<number | null> {
  const id = address.toLowerCase();
  for (const field of ["gamesStarted", "gamesPlayed"]) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: `{ players(where: { id: "${id}" }, first: 1) { ${field} } }` }),
    });
    if (!res.ok) throw new Error(`subgraph ${res.status}`);
    const json = (await res.json()) as { data?: { players?: Record<string, number>[] }; errors?: unknown };
    if (json.errors) continue; // field not on this deployment: try the next one
    const row = json.data?.players?.[0];
    return row ? Number(row[field]) || 0 : 0; // no Player entity yet means no games yet
  }
  return null;
}

/**
 * How many game sessions this wallet has started, for the verification gate. Null while unknown
 * (no address, no subgraph, or the read failed). `refresh` re-reads it and returns the new value.
 */
export function useGamesStarted(address: string | undefined) {
  const { data = null, refetch } = useQuery({
    queryKey: ["games-started", address?.toLowerCase()],
    enabled: !!address && !!SUBGRAPH_URL,
    queryFn: () => fetchGamesStarted(address!),
    staleTime: 15_000,
    retry: 1,
  });
  const refresh = async (): Promise<number | null> => {
    if (!address || !SUBGRAPH_URL) return null;
    try { return (await refetch()).data ?? null; } catch { return null; }
  };
  return { gamesStarted: data, refresh };
}
