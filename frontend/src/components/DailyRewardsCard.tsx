// The profile's Daily Rewards card: the five states of the daily reward, with Pip and a claim button.
import { useEffect, useState } from "react";
import Link from "next/link";
import Pip from "./Pip";
import { CoinBurst, LineIcon, SegmentBar } from "./FeelFx";
import { useDailyProgress, useClaimable } from "../hooks/useDailyRewards";
import { useClaimDailyRewards } from "../hooks/useClaimDailyRewards";
import { useAuth } from "../auth/AuthContext";
import { claimView, resetsIn, type ClaimView } from "../lib/rewardsV8";

interface Props {
  address: `0x${string}` | undefined;
  verified: boolean;
}

/** Game-like card at the top of your profile. Shows one of five states: unverified, waiting, claimed, nothing yet, all done. */
export default function DailyRewardsCard({ address, verified }: Props) {
  const { raw } = useDailyProgress(address);
  const { claimable } = useClaimable(address);
  const claimer = useClaimDailyRewards();
  const { authType } = useAuth();
  const isEmail = authType === "magic";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const view: ClaimView = claimView({ verified, progress: raw, claimable, nowSec: Math.floor(now / 1000) });
  const busy = claimer.status === "signing" || claimer.status === "claiming";

  return (
    <section className={`dr-card dr-card--${view.kind}`} aria-label="Daily rewards">
      <div className="dr-card__head">
        <Pip mood={moodFor(view.kind)} size={72} className="dr-card__pip" />
        <div className="dr-card__titles">
          <p className="dr-card__eyebrow">Daily rewards</p>
          <Title view={view} />
        </div>
      </div>

      {view.kind === "waiting" && (
        <>
          <p className="dr-card__amount">{view.label}</p>
          {view.expiryLabel && (
            <p className="dr-card__meta"><LineIcon name="target" size={14} /> {view.expiryLabel}</p>
          )}
          {claimer.status === "signing" && (
            <p className="dr-card__status"><LineIcon name="wallet" size={18} /> Confirm in your wallet</p>
          )}
          {claimer.status === "claiming" && isEmail && (
            <p className="dr-card__status"><LineIcon name="chain" size={18} /> Claiming...</p>
          )}
          {claimer.status === "error" && claimer.error && (
            <p className="dr-card__status dr-card__status--error"><LineIcon name="refresh" size={18} /> {claimer.error}</p>
          )}
          <button
            type="button"
            className="btn btn--primary btn--block dr-card__primary"
            disabled={busy || !address}
            onClick={() => address && void claimer.claim(address)}
          >
            {claimer.status === "error" ? "Try again" : view.label}
          </button>
        </>
      )}

      {claimer.status === "claimed" && claimer.claimed && (
        <div className="dr-card__success" role="status">
          <CoinBurst />
          <span className="dr-card__success-text">+{claimer.claimed.amountG} G$ claimed</span>
        </div>
      )}

      {view.kind === "unverified" && (
        <p className="dr-card__meta">Your rewards unlock once your identity is verified.</p>
      )}

      {view.kind === "nothing" && (
        <>
          <SegmentBar filled={view.cycle.done} total={view.cycle.of} />
          <p className="dr-card__meta">
            {view.cycle.done === 0 ? `${view.rewardG} G$ for every ${view.cycle.of} games` : `${view.gamesToNext} more ${view.gamesToNext === 1 ? "game" : "games"} to your reward`}
          </p>
          <Link href="/" className="btn btn--primary btn--block dr-card__primary">Play</Link>
        </>
      )}

      {view.kind === "claimed" && (
        <>
          <SegmentBar filled={view.cycle.done} total={view.cycle.of} />
          <p className="dr-card__meta">{view.gamesToNext} {view.gamesToNext === 1 ? "game" : "games"} to your next reward</p>
          <Link href="/" className="btn btn--primary btn--block dr-card__primary">Play</Link>
        </>
      )}

      {view.kind === "all" && (
        <p className="dr-card__meta"><LineIcon name="moon" size={14} /> {resetsIn(now)}</p>
      )}
    </section>
  );
}

function moodFor(kind: ClaimView["kind"]): "wow" | "cheer" | "soft" | "focus" {
  switch (kind) {
    case "waiting": return "wow";
    case "unverified": return "soft";
    case "nothing": return "focus";
    default: return "cheer";
  }
}

function Title({ view }: { view: ClaimView }) {
  switch (view.kind) {
    case "unverified":
      return <p className="dr-card__title">Verify to start earning 25 G$ rewards</p>;
    case "waiting":
      return <p className="dr-card__title">Your reward is ready to claim</p>;
    case "claimed":
      return (
        <p className="dr-card__title">
          {view.claimedToday} of {view.rewardsPerPlayer} rewards claimed today. {view.toUnlock} more to unlock
        </p>
      );
    case "all":
      return <p className="dr-card__title">All rewards claimed today. Come back tomorrow.</p>;
    case "nothing":
      return (
        <p className="dr-card__title">
          {view.cycle.done === 0 ? "Play BlockSlide to unlock today's reward" : `${view.gamesToNext} more to unlock today's reward`}
        </p>
      );
  }
}
