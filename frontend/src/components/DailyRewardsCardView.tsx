// The pure view of the profile's Daily Rewards card: all five states and the claim outcomes.
// No chain or hook imports, so the preview page and the tests can render every state with fixtures.
import Link from "next/link";
import Pip from "./Pip";
import { CoinBurst, LineIcon, SegmentBar } from "./FeelFx";
import type { ClaimStatus } from "../hooks/useClaimDailyRewards";
import { resetsIn, type ClaimView } from "../lib/rewardsV8";

export interface ClaimState {
  status: ClaimStatus;
  /** Friendly line for a failed claim (never the chain error). */
  error: string | null;
  /** The failure is "not verified": show the verify action. */
  verify: boolean;
  claimed: { count: number; amountG: number } | null;
}

export interface DailyRewardsCardViewProps {
  view: ClaimView;
  claim: ClaimState;
  /** Email (Magic) accounts claim with no wallet prompt. */
  isEmail: boolean;
  canClaim: boolean;
  now: number;
  onClaim: () => void;
  onVerify: () => void;
}

export function DailyRewardsCardView({ view, claim, isEmail, canClaim, now, onClaim, onVerify }: DailyRewardsCardViewProps) {
  const busy = claim.status === "signing" || claim.status === "claiming";
  return (
    <section id="daily-rewards" className={`dr-card dr-card--${view.kind}`} aria-label="Daily rewards">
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
          {claim.status === "signing" && (
            <p className="dr-card__status"><LineIcon name="wallet" size={18} /> Confirm in your wallet</p>
          )}
          {claim.status === "claiming" && isEmail && (
            <p className="dr-card__status"><LineIcon name="chain" size={18} /> Claiming...</p>
          )}
          {claim.status === "error" && claim.error && (
            <p className="dr-card__status dr-card__status--error" role="alert">
              <LineIcon name="refresh" size={18} /> {claim.error}
            </p>
          )}
          {claim.status === "error" && claim.verify ? (
            <button type="button" className="btn btn--primary btn--block dr-card__primary" onClick={onVerify}>
              Verify identity
            </button>
          ) : (
            <button
              type="button"
              className="btn btn--primary btn--block dr-card__primary"
              disabled={busy || !canClaim}
              onClick={onClaim}
            >
              {claim.status === "error" ? "Try again" : view.label}
            </button>
          )}
        </>
      )}

      {claim.status === "claimed" && claim.claimed && (
        <div className="dr-card__success" role="status">
          <CoinBurst />
          <span className="dr-card__success-text">+{claim.claimed.amountG} G$ claimed</span>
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
          {view.rewardsPerPlayer - view.toUnlock} of {view.rewardsPerPlayer} rewards earned today. {view.toUnlock} more to unlock
        </p>
      );
    case "all":
      return <p className="dr-card__title">All rewards earned today. Come back tomorrow.</p>;
    case "nothing":
      return (
        <p className="dr-card__title">
          {view.cycle.done === 0 ? "Play BlockSlide to unlock today's reward" : `${view.gamesToNext} more to unlock today's reward`}
        </p>
      );
  }
}
