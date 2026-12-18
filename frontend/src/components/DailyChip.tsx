// The play-screen daily progress chip. Reads the chain, shows DailyChipView. Hidden until the player is verified.
import Link from "next/link";
import { useDailyProgress, useClaimable } from "../hooks/useDailyRewards";
import { dailyCardHref, dailyChipState, type DailyChipState } from "../lib/dailyChip";
import { LineIcon, SegmentBar } from "./FeelFx";

export function DailyChipView({ state, address }: { state: DailyChipState; address: string }) {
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
        <div className="dchip dchip--done" role="status">
          <LineIcon name="moon" size={16} />
          <span className="dchip__label">Done for today</span>
          <SegmentBar filled={state.of} total={state.of} />
        </div>
      );
    case "progress":
      return (
        <div className="dchip" role="status" aria-label={`${state.done} of ${state.of} games toward today's reward`}>
          <LineIcon name="coin" size={18} />
          <span className="dchip__label">{state.done}/{state.of} today</span>
          <SegmentBar filled={state.done} total={state.of} />
        </div>
      );
  }
}

export default function DailyChip({ address, verified }: { address: `0x${string}`; verified: boolean }) {
  const { raw } = useDailyProgress(address);
  const { claimable } = useClaimable(address);
  const state = dailyChipState({ verified, progress: raw, claimable, nowSec: Math.floor(Date.now() / 1000) });
  return <DailyChipView state={state} address={address} />;
}
