import { useReadContract } from "wagmi";
import { GAME2048_MERGED_ABI } from "../lib/abiMerged";
import { GAME2048_ADDRESS, UNDO_ENABLED } from "../lib/constants";

/** The Undo credit price in wei, read from the chain (never hard-coded). Undefined while unknown. */
export function useUndoPrice(): bigint | undefined {
  const { data } = useReadContract({
    address: GAME2048_ADDRESS,
    abi: GAME2048_MERGED_ABI,
    functionName: "undoPrice",
    query: { enabled: UNDO_ENABLED, staleTime: 60_000 },
  });
  return data as bigint | undefined;
}
