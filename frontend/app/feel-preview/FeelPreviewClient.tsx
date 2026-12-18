"use client";

// Preview-only: every game-over and celebration state with fixture data, so each one can be checked
// on a phone without a wallet. Not rendered on production (VERCEL_ENV=production) or with the flag off.
import { useEffect, useState } from "react";
import GameOverSheet from "../../src/components/GameOverSheet";
import ChristmasPip from "../../src/components/ChristmasPip";
import UnsavedGameGuard from "../../src/components/UnsavedGameGuard";
import StreakBadgesCard from "../../src/components/StreakBadgesCard";
import { ALL_DONE_LINES, TIER_LINES, progressCopy, type SubmitStage } from "../../src/lib/celebration";

const STATES = [
  "ready", "ready-unverified", "email-saving", "wallet-confirm", "wallet-saving", "rejected", "error",
  "best-more", "better-one", "lower-under", "earned", "earned-signing", "earned-claimed", "earned-error", "pill", "all-done", "unverified-done", "christmas",
  "unsaved-guard", "streak-prompt", "streak-prompt-claiming", "streak-prompt-error", "streak-card",
] as const;
type State = (typeof STATES)[number];

const progress = (p: Parameters<typeof progressCopy>[0]) => progressCopy(p, 2, []);
const base = { verified: true, score: 1200, minScore: 500, rewardG: 25, rewardsPerPlayer: 4, rewardsLeft: 4, gamesPerReward: 7, known: true, earnedG: null as number | null };

/** The claim state for the earned fixtures: idle, signing, claimed, or the friendly error. */
function claimFor(s: State): { status: "idle" | "signing" | "claimed" | "error"; error: string | null; verify: boolean; claimed: { count: number; amountG: number } | null } {
  if (s === "earned-signing") return { status: "signing", error: null, verify: false, claimed: null };
  if (s === "earned-claimed") return { status: "claimed", error: null, verify: false, claimed: { count: 1, amountG: 25 } };
  if (s === "earned-error") return { status: "error", error: "Something went wrong claiming your reward. Nothing was lost. Try again.", verify: false, claimed: null };
  return { status: "idle", error: null, verify: false, claimed: null };
}

const isEarned = (s: State) => s === "earned" || s === "earned-signing" || s === "earned-claimed" || s === "earned-error";

function fixture(s: State) {
  const common = {
    score: s === "best-more" ? 5240 : s === "better-one" ? 2600 : s === "lower-under" ? 310 : 4820,
    highestTile: s === "best-more" ? 1024 : 512,
    newBest: s === "ready" || s === "ready-unverified" || s === "best-more" || isEarned(s),
    isEmail: s === "email-saving",
    hint: s === "ready-unverified" ? "Verify your identity to submit your score on-chain" : null,
    verified: s !== "ready-unverified",
    daily: { done: 4, of: 7, rewardG: 25 },
    error: s === "error" ? "execution reverted: NotVerifiedHuman" : null,
    streak: { days: 3, active: true },
    streakBadge: s === "streak-prompt" ? { tier: 7 as const, status: "idle" as const, error: null, onClaim: () => {} }
      : s === "streak-prompt-claiming" ? { tier: 7 as const, status: "claiming" as const, error: null, onClaim: () => {} }
      : s === "streak-prompt-error" ? { tier: 7 as const, status: "error" as const, error: "Something went wrong claiming your badge. Nothing was lost. Try again.", onClaim: () => {} }
      : null,
    onSubmit: () => {}, onPlayAgain: () => {}, onJourney: () => {},
    claim: claimFor(s),
    claimLabel: "Claim 25 G$", onClaimNow: () => {}, onVerifyClaim: () => {},
  };
  const stageFor: Record<State, SubmitStage> = {
    ready: "ready", "ready-unverified": "ready", "email-saving": "saving", "wallet-confirm": "confirm-wallet",
    "wallet-saving": "saving", rejected: "rejected", error: "error", christmas: "ready",
    "unsaved-guard": "ready", "streak-prompt": "done", "streak-prompt-claiming": "done", "streak-prompt-error": "done", "streak-card": "ready",
    "best-more": "done", "better-one": "done", "lower-under": "done", earned: "done", "earned-signing": "done", "earned-claimed": "done", "earned-error": "done", pill: "ready", "all-done": "done", "unverified-done": "done",
  };
  const celebration = (() => {
    if (stageFor[s] !== "done") return null;
    if (s === "best-more") return { line: TIER_LINES.best[0], tierBest: true, progress: progress({ ...base, gamesToday: 4, verified: true, score: 5240, earnedG: null }) };
    if (s === "better-one") return { line: TIER_LINES.better[1], tierBest: false, progress: progress({ ...base, gamesToday: 6, score: 2600, earnedG: null }) };
    if (s === "lower-under") return { line: TIER_LINES.lower[0], tierBest: false, progress: progress({ ...base, gamesToday: 2, score: 310, earnedG: null }) };
    if (isEarned(s)) return { line: TIER_LINES.best[1], tierBest: true, progress: progress({ ...base, gamesToday: 7, earnedG: 25 }) };
    if (s === "all-done") return { line: ALL_DONE_LINES[1], tierBest: false, progress: progress({ ...base, rewardsLeft: 0, gamesToday: 14 }) };
    if (s === "streak-prompt" || s === "streak-prompt-claiming" || s === "streak-prompt-error") return { line: TIER_LINES.lower[2], tierBest: false, progress: progress({ ...base, verified: true, gamesToday: 5, earnedG: null }) };
    return { line: TIER_LINES.lower[2], tierBest: false, progress: progress({ ...base, verified: false, gamesToday: 0 }) };
  })();
  return { stage: stageFor[s], ...common, celebration };
}

export default function FeelPreviewClient() {
  // Read ?state= after mount: the server render and the first client render must match (no window access in render).
  const [state, setState] = useState<State>("ready");
  useEffect(() => {
    const s = new URLSearchParams(window.location.search).get("state");
    if ((STATES as readonly string[]).includes(s ?? "")) setState(s as State);
  }, []);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => { setCollapsed(state === "pill"); }, [state]);
  const f = fixture(state === "christmas" ? "ready" : state === "pill" ? "ready" : state);
  if (state === "streak-card") {
    return (
      <main className="feel-preview">
        <nav className="feel-preview__nav" aria-label="States">
          {STATES.map((s) => <a key={s} href={`?state=${s}`} aria-current={s === state ? "page" : undefined}>{s}</a>)}
        </nav>
        <div className="feel-preview__profile">
          <StreakBadgesCard streak={16} claimed={new Set([3])} canClaim pendingTier={null} onClaim={() => {}} />
        </div>
      </main>
    );
  }
  return (
    <main className="feel-preview">
      <nav className="feel-preview__nav" aria-label="States">
        {STATES.map((s) => <a key={s} href={`?state=${s}`} aria-current={s === state ? "page" : undefined}>{s}</a>)}
      </nav>
      {state === "christmas" ? (
        <ChristmasPip show day="2026-12-25" />
      ) : collapsed ? (
        <button type="button" className="gos-pill" onClick={() => setCollapsed(false)}>
          <span>Score {f.score.toLocaleString()} · 0/7</span>
          <span className="gos-pill__unsaved">Not saved</span>
        </button>
      ) : (
        <>
        <GameOverSheet
          onClose={() => setCollapsed(true)}
          claim={f.claim}
          claimLabel={f.claimLabel}
          onClaimNow={f.onClaimNow}
          onVerifyClaim={f.onVerifyClaim}
          stage={f.stage}
          score={f.score}
          highestTile={f.highestTile}
          newBest={f.newBest}
          isEmail={f.isEmail}
          hint={f.hint}
          verified={f.verified}
          daily={f.daily}
          error={f.error}
          streak={f.streak}
          celebration={f.celebration}
          onSubmit={f.onSubmit}
          onPlayAgain={f.onPlayAgain}
          onJourney={f.onJourney}
          streakBadge={f.streakBadge}
        />
        {state === "unsaved-guard" && <UnsavedGameGuard rewardG={25} onSubmit={() => {}} onDiscard={() => {}} onCancel={() => {}} />}
        </>
      )}
    </main>
  );
}
