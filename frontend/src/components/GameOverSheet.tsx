import { useState, type ReactNode } from "react";
import Pip from "./Pip";
import { CloseIcon, FlameIcon } from "./icons";
import { CoinFly, LineIcon, SegmentBar, Sparkles, TileConfetti } from "./FeelFx";
import { useCountUp } from "../hooks/useCountUp";
import { STAGE_MOOD, type Line, type ProgressCopy, type SubmitStage } from "../lib/celebration";
import { sheetClosable } from "../lib/modalControl";
import type { ClaimStatus } from "../hooks/useClaimDailyRewards";
import Modal from "./Modal";
import { capReadyLine } from "../lib/dailyReward";

export interface GameOverSheetProps {
  stage: SubmitStage;
  score: number;
  highestTile: number;
  /** The score beats the on-chain best (shown as the New best badge before submit). */
  newBest: boolean;
  /** Email (Magic) account: the saving copy has no "wallet" step. */
  isEmail: boolean;
  /** Shown under the score in the ready stage: connect or verify hints. Null when nothing is needed. */
  hint: string | null;
  /** Verified to submit: the ready stage shows the daily progress preview. Unverified players see the verify note. */
  verified: boolean;
  /** Today's progress before this game (cycleGames of gamesPerReward) and the reward size. Null while loading. */
  /** rewardsLeft and rewardsPerPlayer (the daily cap) decide whether the progress bar or the cap line shows. */
  daily: { done: number; of: number; rewardG: number; rewardsLeft?: number; rewardsPerPlayer?: number } | null;
  /** Raw error text from the submit (shown small, after a friendly line). */
  error: string | null;
  /** The submit's failure as the sheet shows it: an optional title, a support code, and whether it may still land. */
  issue?: { title: string | null; code: string; pending: boolean; action?: "retry" | "new_game" } | null;
  /** Celebration after a confirmed submit. */
  celebration: { line: Line; progress: ProgressCopy; tierBest: boolean; tier?: "best" | "better" | "lower" } | null;
  onSubmit: () => void;
  onPlayAgain: () => void;
  onJourney: () => void;
  /** Collapse the sheet to the floating pill. The score and the Submit action stay available from the pill. */
  onClose: () => void;
  /** The reward is earned but not yet paid: the claim runs from this dialog. */
  claim: { status: ClaimStatus; error: string | null; code?: string | null; verify: boolean; claimed: { count: number; amountG: number } | null };
  /** "Claim 25 G$" (the waiting amount). */
  claimLabel: string;
  onClaimNow: () => void;
  onVerifyClaim: () => void;
  /** On-chain streak, shown in the celebration. */
  streak: { days: number; active: boolean } | null;
  /** Sends the failure's details to support. Returns false when there is nothing to send. Optional. */
  onReport?: () => boolean;
  /** Extra content shown in the done stage (e.g. challenge share). */
  children?: ReactNode;
}

const FRIENDLY_ERROR = "Something went wrong saving your game. Your run is still here.";

/** The game-over dialog after a game ends: submit, confirming, saving, the celebration, or a retry. Centred on every screen. */
export default function GameOverSheet(p: GameOverSheetProps) {
  // The score counts up from 0 when the celebration opens; everywhere else it shows the final number.
  const shownScore = useCountUp(p.score, 520, p.stage === "done" && !!p.celebration);
  const claimBusy = p.claim.status === "signing" || p.claim.status === "claiming";
  const closable = sheetClosable(p.stage, claimBusy);
  const parts = p.stage === "done" && p.celebration ? donePart(p, shownScore) : activePart(p);
  return (
    <Modal open titleId="gos-title" closable={closable} onRequestClose={p.onClose} returnFocusSelector=".gos-pill" className={`gos gos--${p.stage}`}>
      <h2 id="gos-title" className="gos__sr">Game over</h2>
      {closable ? (
        <button type="button" className="gos__close" aria-label="Close" onClick={p.onClose}>
          <CloseIcon size={18} />
        </button>
      ) : (
        <span className="gos__saving" role="status" aria-live="polite">Saving…</span>
      )}
      <div className="modal__body" data-stage={p.stage}>{parts.body}</div>
      {parts.actions && <div className="modal__footer">{parts.actions}</div>}
    </Modal>
  );
}

/** Body and footer actions for the submit stages. The actions sit outside the scrolling body, so they stay on screen. */
function activePart(p: GameOverSheetProps): { body: ReactNode; actions: ReactNode | null } {
  // Ready is happy, or wow for a new best. The saving and confirm stages use the focused face.
  const mood = p.stage === "ready" ? (p.newBest ? "wow" : "cheer") : STAGE_MOOD[p.stage];
  const actions = p.stage === "ready" || p.stage === "rejected" ? (
    <>
      <button type="button" className="btn btn--primary btn--block gos__primary" data-autofocus onClick={p.onSubmit}>Submit score</button>
    </>
  ) : p.stage === "error" ? (
    <>
      {p.issue?.action === "new_game" ? (
        <button type="button" className="btn btn--primary btn--block gos__primary" data-autofocus onClick={p.onPlayAgain}>Start a new game</button>
      ) : (
        <button type="button" className="btn btn--primary btn--block gos__primary" data-autofocus onClick={p.onSubmit}>
          {p.issue?.pending ? "Check again" : <><LineIcon name="refresh" size={16} /> Retry</>}
        </button>
      )}
    </>
  ) : null;
  const body = (
    <div className="gos__body">
      <div className="gos__head">
        <Pip mood={mood} size={64} className="gos__pip" action={p.stage === "saving" || p.stage === "confirm-wallet" ? "saving" : "idle"} />
        <div className="gos__titles">
          <p className="gos__eyebrow">Game over</p>
          <p className="gos__score" data-testid="gos-score">{p.score.toLocaleString("en-US")}</p>
          <p className="gos__sub">Best tile {p.highestTile.toLocaleString("en-US")}</p>
        </div>
        {p.stage === "ready" && p.newBest && (
          <span className="gos__badge"><LineIcon name="flame" size={16} /> New best</span>
        )}
      </div>

      {p.stage === "ready" && <ReadyNote p={p} />}

      {p.stage === "confirm-wallet" && (
        <Status icon="wallet" title="Confirm in your wallet" sub="Your score is ready to save." spin={false} />
      )}

      {p.stage === "saving" && (
        <Status
          icon="chain"
          title={p.isEmail ? "Saving your game on Celo..." : "Saving on Celo..."}
          sub="This takes a few seconds."
          spin
        />
      )}

      {p.stage === "rejected" && (
        <Status icon="refresh" title="No worries. Tap Submit to try again." sub="Your run is saved on this device until you submit." spin={false} />
      )}

      {p.stage === "error" && (
        <>
          <Status icon={p.issue?.pending ? "chain" : "refresh"} title={p.issue?.title ?? FRIENDLY_ERROR} spin={false} small />
          {p.issue && <p className="gos__code">Error code {p.issue.code}</p>}
          {p.onReport && <ReportProblem onReport={p.onReport} />}
        </>
      )}
    </div>
  );
  return { body, actions };
}

/** Sends the redacted failure details to support. The player sees only a confirmation. */
function ReportProblem({ onReport }: { onReport: () => boolean }) {
  const [sent, setSent] = useState(false);
  if (sent) return <p className="gos__code" role="status">Thanks. We have the details and will look into it.</p>;
  return (
    <button type="button" className="btn btn--block gos__report" onClick={() => setSent(onReport())}>
      Report problem
    </button>
  );
}

/** Ready stage, between the score and Submit: the daily progress preview (verified), or the verify note (unverified). */
function ReadyNote({ p }: { p: GameOverSheetProps }) {
  const hint = p.hint && <p className="gos__hint"><LineIcon name="shield" size={14} /> {p.hint}</p>;
  if (!p.verified) {
    return hint || <p className="gos__hint"><LineIcon name="shield" size={14} /> Verify your identity to start earning {p.daily?.rewardG ?? 25} G$ rewards</p>;
  }
  return (
    <>
      {p.daily && p.daily.rewardsLeft !== undefined && p.daily.rewardsLeft <= 0 && (
        <div className="gos__daily">
          <p className="gos__daily-text" data-testid="cap-line">{capReadyLine(p.daily.rewardsPerPlayer ?? p.daily.of)}</p>
        </div>
      )}
      {p.daily && (p.daily.rewardsLeft === undefined || p.daily.rewardsLeft > 0) && (
        <div className="gos__daily">
          <SegmentBar filled={p.daily.done} total={p.daily.of} />
          <p className="gos__daily-text">
            {p.daily.done}/{p.daily.of} today. Submit to count toward your {p.daily.rewardG} G$
          </p>
        </div>
      )}
      {hint}
    </>
  );
}

function Status({ icon, title, sub, spin, small }: { icon: "wallet" | "chain" | "refresh"; title: string; sub?: string; spin: boolean; small?: boolean }) {
  return (
    <div className={`gos__status ${spin ? "gos__status--spin" : ""}`} role="status" aria-live="polite">
      <span className="gos__status-icon"><LineIcon name={icon} size={22} /></span>
      <div>
        <p className={`gos__status-title ${small ? "gos__status-title--small" : ""}`}>{title}</p>
        {sub && <p className="gos__sub">{sub}</p>}
      </div>
    </div>
  );
}

/** Claim progress under the reward: confirm in wallet, claiming, the error (friendly), or the paid amount. */
function ClaimStatusLine({ claim }: { claim: GameOverSheetProps["claim"] }) {
  if (claim.claimed) {
    return (
      <p className="gos__claimed" role="status">
        <CoinFly /> +{claim.claimed.amountG} G$ claimed
      </p>
    );
  }
  if (claim.status === "claimed") return <p className="gos__claimed" role="status">Reward claimed</p>;
  if (claim.status === "signing") return <p className="gos__claim-status" role="status"><LineIcon name="wallet" size={16} /> Confirm in your wallet</p>;
  if (claim.status === "claiming") return <p className="gos__claim-status" role="status"><LineIcon name="chain" size={16} /> Claiming…</p>;
  if (claim.status === "error" && claim.error) {
    return (
      <p className="gos__claim-status gos__claim-status--error" role="alert">
        <LineIcon name="refresh" size={16} /> {claim.error}
        {claim.code && <span className="gos__code"> Error code {claim.code}</span>}
      </p>
    );
  }
  return null;
}

function donePart(p: GameOverSheetProps, shownScore: number): { body: ReactNode; actions: ReactNode } {
  const c = p.celebration!;
  const earned = c.progress.kind === "earned";
  const { status, verify, claimed } = p.claim;
  const claiming = status === "signing" || status === "claiming";
  // Claim straight from the reward: one primary action, the claim status lines above it.
  const claimActions = claimed ? (
    <>
      <button type="button" className="btn btn--primary btn--block gos__primary" data-autofocus onClick={p.onPlayAgain}>Play again</button>
      <button type="button" className="gos__secondary" onClick={p.onJourney}>See your journey</button>
    </>
  ) : verify ? (
    <>
      <button type="button" className="btn btn--primary btn--block gos__primary" data-autofocus onClick={p.onVerifyClaim}>Verify identity</button>
      <button type="button" className="gos__secondary" onClick={p.onPlayAgain} disabled={claiming}>Play again</button>
    </>
  ) : (
    <>
      <button type="button" className="btn btn--primary btn--block gos__primary" data-autofocus disabled={claiming} onClick={p.onClaimNow}>
        {claiming ? "Claiming…" : status === "error" ? "Try again" : p.claimLabel}
      </button>
      <button type="button" className="gos__secondary" onClick={p.onPlayAgain} disabled={claiming}>Play again</button>
    </>
  );
  const actions = earned ? claimActions : (
    <>
      <button type="button" className="btn btn--primary btn--block gos__primary" data-autofocus onClick={p.onPlayAgain}>Play again</button>
      <button type="button" className="gos__secondary" onClick={p.onJourney}>See your journey</button>
    </>
  );
  const body = (
    <div className="gos__body gos__body--done" data-testid="celebration">
      {(c.tierBest || earned) && <TileConfetti />}
      {!earned && (c.tier ?? (c.tierBest ? "best" : "lower")) !== "lower" && <Sparkles count={c.tierBest ? 8 : 4} />}
      <div className="gos__head">
        <Pip mood={earned ? "wow" : c.line.mood} size={72} className="gos__pip" action={earned ? "reward" : (c.tier ?? (c.tierBest ? "best" : "lower"))} />
        <div className="gos__titles">
          <p className="gos__score gos__score--small">{shownScore.toLocaleString("en-US")}</p>
          <p className="gos__sub">Best tile {p.highestTile.toLocaleString("en-US")}</p>
        </div>
      </div>

      {!earned && <p className="gos__line" data-testid="celebration-line"><span className="gos__line-icon"><LineIcon name={c.line.icon} size={18} /></span>{c.line.text}</p>}

      {p.streak && p.streak.days > 0 && (
        <span className={`gos__streak-badge ${p.streak.active ? "" : "gos__streak-badge--paused"}`}>
          <FlameIcon size={14} /> {p.streak.days}-day streak{p.streak.active ? "" : " (paused)"}
        </span>
      )}
      <div className={`gos__reward gos__reward--${c.progress.kind}`} role="status">
        {earned && <CoinFly />}
        <span className="gos__reward-icon"><LineIcon name={c.progress.icon} size={20} /></span>
        <div className="gos__reward-text">
          <p className={earned ? "gos__reward-big" : "gos__reward-main"}>{c.progress.text}</p>
          {c.progress.sub && <p className="gos__sub">{c.progress.sub}</p>}
        </div>
      </div>

      {c.progress.kind !== "unverified" && c.progress.kind !== "all" && (
        <SegmentBar filled={c.progress.filled} total={c.progress.total} />
      )}

      {earned && <ClaimStatusLine claim={p.claim} />}

      {p.children}

    </div>
  );
  return { body, actions };
}
