"use client";

// Preview-only: every game-over and celebration state with fixture data, so each one can be checked
// on a phone without a wallet. Not rendered on production (VERCEL_ENV=production) or with the flag off.
import { useState } from "react";
import GameOverSheet from "../../src/components/GameOverSheet";
import ChristmasPip from "../../src/components/ChristmasPip";
import { ALL_DONE_LINES, TIER_LINES, progressCopy, type SubmitStage } from "../../src/lib/celebration";

const STATES = [
  "ready", "ready-unverified", "email-saving", "wallet-confirm", "wallet-saving", "rejected", "error",
  "best-more", "better-one", "lower-under", "paid", "all-done", "unverified-done", "christmas",
] as const;
type State = (typeof STATES)[number];

const progress = (p: Parameters<typeof progressCopy>[0]) => progressCopy(p, 2, []);
const base = { verified: true, score: 1200, minScore: 500, rewardG: 25, rewardsPerPlayer: 4, rewardsLeft: 4, gamesPerReward: 7, known: true, paidG: null as number | null };

function fixture(s: State) {
  const common = {
    score: s === "best-more" ? 5240 : s === "better-one" ? 2600 : s === "lower-under" ? 310 : 4820,
    highestTile: s === "best-more" ? 1024 : 512,
    newBest: s === "ready" || s === "ready-unverified" || s === "best-more" || s === "paid",
    isEmail: s === "email-saving",
    hint: s === "ready-unverified" ? "Verify your identity to submit your score on-chain" : null,
    error: s === "error" ? "execution reverted: NotVerifiedHuman" : null,
    streak: { days: 3, active: true },
    onSubmit: () => {}, onPlayAgain: () => {}, onJourney: () => {},
  };
  const stageFor: Record<State, SubmitStage> = {
    ready: "ready", "ready-unverified": "ready", "email-saving": "saving", "wallet-confirm": "confirm-wallet",
    "wallet-saving": "saving", rejected: "rejected", error: "error", christmas: "ready",
    "best-more": "done", "better-one": "done", "lower-under": "done", paid: "done", "all-done": "done", "unverified-done": "done",
  };
  const celebration = (() => {
    if (stageFor[s] !== "done") return null;
    if (s === "best-more") return { line: TIER_LINES.best[0], tierBest: true, progress: progress({ ...base, gamesToday: 4, verified: true, score: 5240, paidG: null }) };
    if (s === "better-one") return { line: TIER_LINES.better[1], tierBest: false, progress: progress({ ...base, gamesToday: 6, score: 2600, paidG: null }) };
    if (s === "lower-under") return { line: TIER_LINES.lower[0], tierBest: false, progress: progress({ ...base, gamesToday: 2, score: 310, paidG: null }) };
    if (s === "paid") return { line: TIER_LINES.best[1], tierBest: true, progress: progress({ ...base, gamesToday: 7, paidG: 25 }) };
    if (s === "all-done") return { line: ALL_DONE_LINES[1], tierBest: false, progress: progress({ ...base, rewardsLeft: 0, gamesToday: 14 }) };
    return { line: TIER_LINES.lower[2], tierBest: false, progress: progress({ ...base, verified: false, gamesToday: 0 }) };
  })();
  return { stage: stageFor[s], ...common, celebration };
}

export default function FeelPreviewClient() {
  const [state] = useState<State>(() => {
    if (typeof window === "undefined") return "ready";
    const s = new URLSearchParams(window.location.search).get("state");
    return (STATES as readonly string[]).includes(s ?? "") ? (s as State) : "ready";
  });
  const f = fixture(state === "christmas" ? "ready" : state);
  return (
    <main className="feel-preview">
      <nav className="feel-preview__nav" aria-label="States">
        {STATES.map((s) => <a key={s} href={`?state=${s}`} aria-current={s === state ? "page" : undefined}>{s}</a>)}
      </nav>
      {state === "christmas" ? (
        <ChristmasPip show day="2026-12-25" />
      ) : (
        <GameOverSheet
          stage={f.stage}
          score={f.score}
          highestTile={f.highestTile}
          newBest={f.newBest}
          isEmail={f.isEmail}
          hint={f.hint}
          error={f.error}
          streak={f.streak}
          celebration={f.celebration}
          onSubmit={f.onSubmit}
          onPlayAgain={f.onPlayAgain}
          onJourney={f.onJourney}
        />
      )}
    </main>
  );
}
