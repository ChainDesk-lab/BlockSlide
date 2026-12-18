import { daysToGoCopy, tierStates, type StreakTier } from "../lib/streakBadges";

export interface StreakBadgesCardProps {
  streak: number;
  claimed: ReadonlySet<number>;
  /** Only the player's own profile can claim; others see earned or locked. */
  canClaim: boolean;
  /** The tier a claim is running for, if any. */
  pendingTier: StreakTier | null;
  onClaim: (tier: StreakTier) => void;
}

const TIER_NAME: Record<StreakTier, string> = { 3: "3-Day Streak", 7: "7-Day Streak", 14: "14-Day Streak", 30: "30-Day Streak" };

/** The profile's Badges section for the streak tiers: earned tiles in colour, locked ones greyed with the days left. */
export default function StreakBadgesCard({ streak, claimed, canClaim, pendingTier, onClaim }: StreakBadgesCardProps) {
  const states = tierStates(streak, claimed);
  return (
    <section className="streak-badges" aria-labelledby="streak-badges-title">
      <h3 id="streak-badges-title" className="streak-badges__title">Streak badges</h3>
      <ul className="streak-badges__grid">
        {states.map((s) => {
          const art = `/badges/streak/${s.tier}.svg`;
          if (s.kind === "claimed") {
            return (
              <li key={s.tier} className="streak-badges__tile streak-badges__tile--earned">
                <img src={art} alt="" width={64} height={64} />
                <span>{TIER_NAME[s.tier]}</span>
                <span className="streak-badges__state">Earned</span>
              </li>
            );
          }
          if (s.kind === "claimable" && canClaim) {
            const busy = pendingTier === s.tier;
            return (
              <li key={s.tier} className="streak-badges__tile streak-badges__tile--claimable">
                <img src={art} alt="" width={64} height={64} />
                <span>{TIER_NAME[s.tier]}</span>
                <button type="button" className="btn btn--primary" disabled={busy} aria-label={`Claim the ${TIER_NAME[s.tier]} badge`} onClick={() => onClaim(s.tier)}>
                  {busy ? "Claiming…" : "Claim"}
                </button>
              </li>
            );
          }
          if (s.kind === "claimable") {
            return (
              <li key={s.tier} className="streak-badges__tile streak-badges__tile--locked">
                <img src={art} alt="" width={64} height={64} />
                <span>{TIER_NAME[s.tier]}</span>
                <span className="streak-badges__state">Not earned yet</span>
              </li>
            );
          }
          return (
            <li key={s.tier} className="streak-badges__tile streak-badges__tile--locked">
              <img src={art} alt="" width={64} height={64} />
              <span>{TIER_NAME[s.tier]}</span>
              <span className="streak-badges__state">{daysToGoCopy(s.daysToGo)}</span>
            </li>
          );
        })}
      </ul>
      <p className="streak-badges__note">Badges can&apos;t be transferred. Claim while your streak is running.</p>
    </section>
  );
}
