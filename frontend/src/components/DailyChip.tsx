// The play-screen daily progress chip. Reads the chain, shows DailyChipView. Hidden until the player is verified.
import Link from "next/link";
import { useDailyProgress, useClaimable } from "../hooks/useDailyRewards";
import { dailyCardHref, dailyChipState, type DailyChipState } from "../lib/dailyChip";
import { LineIcon, SegmentBar } from "./FeelFx";
import { capTitle } from "../lib/dailyReward";

export function DailyChipView({ state, address, onOpenJourney }: { state: DailyChipState; address: string; onOpenJourney: () => void }) {
  switch (state.kind) {
    case "hidden":
      return null;
    case "claim":
      return (
        <Link href={dailyCardHref(address)} className="dchip dchip--claim" aria-label={`${state.label}. Open daily rewards`}>
          <LineIcon name="coin" size={18} />
          <span className="dchip__label">{state.label}</span>
          <span className="dchip__chevron" aria-hidden="true">›</span>
        </Link>
      );
    case "done":
      return (
        <button type="button" className="dchip dchip--done" onClick={onOpenJourney} aria-label={`${capTitle(state.of)}. Open your journey`}>
          <LineIcon name="moon" size={16} />
          <span className="dchip__label">{capTitle(state.of)}</span>
        </button>
      );
    case "progress":
      return (
        <button type="button" className="dchip" onClick={onOpenJourney} aria-label={`${state.done} of ${state.of} games toward today's reward. Open your journey`}>
          <LineIcon name="coin" size={18} />
          <span className="dchip__label">{state.done}/{state.of} today</span>
          <SegmentBar filled={state.done} total={state.of} />
        </button>
      );
  }
}

export default function DailyChip({ address, verified, onOpenJourney }: { address: `0x${string}`; verified: boolean; onOpenJourney: () => void }) {
  const { raw } = useDailyProgress(address);
  const { claimable } = useClaimable(address);
  const state = dailyChipState({ verified, progress: raw, claimable, nowSec: Math.floor(Date.now() / 1000) });
  return <DailyChipView state={state} address={address} onOpenJourney={onOpenJourney} />;
}
