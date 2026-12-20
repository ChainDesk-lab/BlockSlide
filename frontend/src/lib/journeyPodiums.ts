import { bounties, type Bounty } from "../config/bounties";

/**
 * How many podium places this wallet holds across the bounties: one per confirmed winner entry whose address
 * matches (a wallet placed in two bounties counts twice). Reads only the bounty config, so no chain call.
 */
export function podiumCount(address: string, list: readonly Bounty[] = bounties): number {
  const wallet = address.toLowerCase();
  let n = 0;
  for (const b of list) {
    for (const w of b.confirmedWinners ?? []) if (w.address.toLowerCase() === wallet) n++;
  }
  return n;
}
