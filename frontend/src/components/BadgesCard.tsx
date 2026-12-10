import { BADGE_GROUPS, claimKey, type BadgeDef, type BadgeTileState, type ClaimTarget } from "../lib/badges";

/**
 * The profile's Badges section (docs/design/ACHIEVEMENT_BADGES.md). Presentational: useBadges owns the
 * reads and the claim, so this renders and tests without a wallet or network.
 */
export function BadgesCard({ tiles, canClaim, pending, error, claimed, onClaim }: {
  tiles: { def: BadgeDef; state: BadgeTileState }[];
  /** The player's own profile, with that wallet connected. */
  canClaim: boolean;
  /** claimKey of the claim in flight. */
  pending: string | null;
  error: string | null;
  /** claimKey of the claim that just confirmed. */
  claimed: string | null;
  onClaim: (target: ClaimTarget) => void;
}) {
  return (
    <section className="card profile2__badges" aria-label="Badges">
      <h2 className="card__title profile2__badges-title">Badges</h2>
      {BADGE_GROUPS.map((group) => {
        const inGroup = tiles.filter((t) => t.def.group === group.key);
        if (inGroup.length === 0) return null;
        return (
          <div key={group.key} className="profile2__badge-group">
            <h3 className="profile2__badge-group-title" id={`badges-${group.key}`}>{group.title}</h3>
            <ul className="profile2__badge-grid" aria-labelledby={`badges-${group.key}`}>
              {inGroup.map(({ def, state }) => (
                <li key={def.key} className={`profile2__badge profile2__badge--${state.kind}`}>
                  <img className="profile2__badge-img" src={def.image} alt="" width={64} height={64} />
                  <p className="profile2__badge-name">{def.name}</p>
                  <BadgeStatus def={def} state={state} pending={pending} claimed={claimed} onClaim={onClaim} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {error && <p className="profile2__badges-note profile2__badges-note--error" role="alert">{error}</p>}
      {canClaim && (
        <p className="profile2__badges-note">
          Claiming is free apart from a little CELO for gas. Badges stay with this wallet: they can&apos;t be transferred.
        </p>
      )}
    </section>
  );
}

function BadgeStatus({ def, state, pending, claimed, onClaim }: {
  def: BadgeDef;
  state: BadgeTileState;
  pending: string | null;
  claimed: string | null;
  onClaim: (target: ClaimTarget) => void;
}) {
  switch (state.kind) {
    case "loading":
      return <span className="skeleton profile2__badge-status" aria-label={`Loading ${def.name}`} />;
    case "unavailable":
      return <p className="profile2__badge-status">Can&apos;t be read right now</p>;
    case "earned":
      return (
        <p className="profile2__badge-status profile2__badge-status--earned">
          ✓ Earned{state.detail ? <span className="profile2__badge-detail">{state.detail}</span> : null}
        </p>
      );
    case "locked":
      return <p className="profile2__badge-status">{state.progress}</p>;
    case "claimable": {
      const key = claimKey(state.target);
      const busy = pending === key;
      return (
        <>
          {state.detail && <p className="profile2__badge-status">{state.detail}</p>}
          <button
            type="button"
            className="profile2__badge-claim"
            disabled={pending !== null || claimed === key}
            onClick={() => onClaim(state.target)}
            aria-label={`Claim the ${def.name} badge`}
          >
            {busy ? "Claiming…" : claimed === key ? "Confirming…" : "Claim"}
          </button>
        </>
      );
    }
  }
}
