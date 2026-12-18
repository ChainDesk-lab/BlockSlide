import Pip from "./Pip";
import { LineIcon } from "./FeelFx";
import { STREAK_PROMPT_NOTE, streakPromptTitle, type StreakTier } from "../lib/streakBadges";
import type { BadgeClaimStatus } from "../hooks/useClaimStreakBadge";

export interface StreakBadgePromptProps {
  tier: StreakTier;
  status: BadgeClaimStatus;
  error: string | null;
  onClaim: () => void;
}

/** Pip's streak prompt: "7-day streak! Claim your badge", the Claim button, and the time note. Shown until claimed. */
export default function StreakBadgePrompt({ tier, status, error, onClaim }: StreakBadgePromptProps) {
  const busy = status === "signing" || status === "claiming";
  const label = status === "signing" ? "Confirm in your wallet" : status === "claiming" ? "Claiming…" : status === "error" ? "Try again" : "Claim";
  return (
    <section className="streak-prompt" aria-labelledby={`streak-prompt-${tier}`} data-testid="streak-prompt">
      <Pip mood="cheer" size={48} className="streak-prompt__pip" />
      <div className="streak-prompt__text">
        <p id={`streak-prompt-${tier}`} className="streak-prompt__title">{streakPromptTitle(tier)}</p>
        <p className="streak-prompt__note">{STREAK_PROMPT_NOTE}</p>
        {error && <p className="streak-prompt__error" role="alert">{error}</p>}
      </div>
      <button type="button" className="btn btn--primary streak-prompt__claim" disabled={busy} onClick={onClaim}>
        <LineIcon name="flame" size={16} /> {label}
      </button>
    </section>
  );
}
