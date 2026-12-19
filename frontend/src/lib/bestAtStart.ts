import { GAME2048_ABI } from "./abi";
import { GAME2048_ADDRESS } from "./constants";

/** How long a game start waits for the on-chain best before going without it. */
export const BEST_READ_TIMEOUT_MS = 5_000;

/**
 * The wallet's on-chain best score, read when a game starts and stored with that game. Null when the read fails
 * or takes too long: the game then has no baseline, and it shows no New best badge.
 */
export async function readBestAtStart(
  client: { readContract: (args: never) => Promise<unknown> },
  address: `0x${string}`,
  timeoutMs: number = BEST_READ_TIMEOUT_MS,
): Promise<number | null> {
  const read = client
    .readContract({ address: GAME2048_ADDRESS, abi: GAME2048_ABI, functionName: "bestScore", args: [address] } as never)
    .then((b) => Number(b as bigint))
    .catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  const result = await Promise.race([read, timeout]);
  clearTimeout(timer);
  return result;
}
