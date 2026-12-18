// The profile's Daily Rewards card: reads the chain and the claim hook, then renders DailyRewardsCardView.
import { useEffect, useState } from "react";
import { useDailyProgress, useClaimable } from "../hooks/useDailyRewards";
import { useClaimDailyRewards } from "../hooks/useClaimDailyRewards";
import { useGoodDollarIdentity } from "../hooks/useGoodDollarIdentity";
import { useAuth } from "../auth/AuthContext";
import { claimView } from "../lib/rewardsV8";
import { DailyRewardsCardView } from "./DailyRewardsCardView";
import { useScrollToAnchorWhenReady } from "../lib/anchorScroll";

export type { ClaimState, DailyRewardsCardViewProps } from "./DailyRewardsCardView";
export { DailyRewardsCardView } from "./DailyRewardsCardView";

interface Props {
  address: `0x${string}` | undefined;
  verified: boolean;
}

export default function DailyRewardsCard({ address, verified }: Props) {
  const { raw, error } = useDailyProgress(address);
  // A link to #daily-rewards lands here once the chain data is in (or the read has failed).
  useScrollToAnchorWhenReady("daily-rewards", raw !== null || error || !address);
  const { claimable } = useClaimable(address);
  const claimer = useClaimDailyRewards();
  const { startVerification } = useGoodDollarIdentity();
  const { authType } = useAuth();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const view = claimView({ verified, progress: raw, claimable, nowSec: Math.floor(now / 1000) });
  return (
    <DailyRewardsCardView
      view={view}
      claim={{ status: claimer.status, error: claimer.error, verify: claimer.verify, claimed: claimer.claimed }}
      isEmail={authType === "magic"}
      canClaim={!!address}
      now={now}
      onClaim={() => address && void claimer.claim(address)}
      onVerify={() => void startVerification()}
    />
  );
}

