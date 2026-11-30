import { offChainPrizeLabel } from "../config/prizePayouts";
import { weiToG, type PrizeFeed } from "../hooks/usePrizePayouts";

const fmt = new Intl.NumberFormat("en-US");

export interface PrizeState { data?: PrizeFeed; loading: boolean; unavailable: boolean }

/**
 * The "G$ paid to players" figure: milestone rewards from the game contract plus bounty prizes
 * from the prize wallet, then any prizes paid outside Celo (in dollars, never added to G$).
 * Until the prize total has been read in full, the value is the milestone total alone and the
 * caption says so; it never shows a partial prize total.
 */
export function paidToPlayers(milestoneG: number, milestonePayouts: number, prizes: PrizeState, unit = " G$"): { value: string; sub: string } {
  const milestone = `${fmt.format(milestoneG)}${unit} in ${fmt.format(milestonePayouts)} milestone rewards`;
  const offChain = offChainPrizeLabel();
  const tail = offChain ? ` · ${offChain}` : "";
  if (prizes.data) {
    const prizeG = weiToG(prizes.data.onChain.totalWei);
    return { value: fmt.format(milestoneG + prizeG), sub: `${milestone} · ${fmt.format(prizeG)}${unit} in bounty prizes${tail}` };
  }
  const why = prizes.unavailable ? "bounty prizes can't be read right now" : "reading bounty prizes…";
  return { value: fmt.format(milestoneG), sub: `${milestone} · ${why}${tail}` };
}
