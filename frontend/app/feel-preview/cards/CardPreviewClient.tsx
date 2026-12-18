"use client";

// Preview-only fixtures for the profile card (five states, claim success, pool low) and the Today board.
import { useEffect, useState } from "react";
import { DailyRewardsCardView, type ClaimState } from "../../../src/components/DailyRewardsCardView";
import { LeaderboardTodayView } from "../../../src/components/LeaderboardToday";
import { claimErrorCopy, claimView, type DailyProgressV8Raw } from "../../../src/lib/rewardsV8";
import { dailyChipState } from "../../../src/lib/dailyChip";
import { DailyChipView } from "../../../src/components/DailyChip";
import { useScrollToAnchorWhenReady } from "../../../src/lib/anchorScroll";
import type { TodayResponse } from "../../../src/lib/leaderboardToday";

const STATES = ["card-unverified", "card-waiting", "card-pool-low", "card-verify", "card-claimed", "card-success", "card-all", "card-nothing", "board-today", "chip-progress", "chip-claim", "chip-done", "card-slow"] as const;
type State = (typeof STATES)[number];

const NOW_MS = Date.UTC(2026, 11, 18, 14, 0);
const NOW = NOW_MS / 1000;
const WEI = 10n ** 18n;
const ME = "0x2222222222222222222222222222222222222222" as const;

const progress = (p: Partial<DailyProgressV8Raw>): DailyProgressV8Raw => ({
  day: 0n, enabled: true, gamesToday: 0n, gamesPerReward: 7n, rewardsPaidToday: 0n, rewardsPerPlayer: 4n,
  rewardAmount: 25n * WEI, minScore: 500n, budgetLeftToday: 0n, poolBalance: 0n, earnedToday: 0n, claimedToday: 0n, ...p,
});
const none = { count: 0n, amount: 0n, oldestExpiry: 0n };
const twoWaiting = { count: 2n, amount: 50n * WEI, oldestExpiry: BigInt(NOW + 6 * 86400) };
const idle: ClaimState = { status: "idle", error: null, verify: false, claimed: null };

const TODAY: TodayResponse = {
  dayStart: "2026-12-18T00:00:00.000Z", resetsAt: "2026-12-19T00:00:00.000Z", complete: true, headBlock: 85_658_623,
  totalPlayers: 5, generatedAt: NOW_MS,
  entries: [
    { address: "0x1111111111111111111111111111111111111111", xp: "2400", games: 14, claimed: 4, firstSeen: null },
    { address: "0x3333333333333333333333333333333333333333", xp: "1180", games: 7, claimed: 2, firstSeen: NOW - 2 * 86400 },
    { address: ME, xp: "640", games: 4, claimed: 1, firstSeen: NOW - 3 * 86400 },
    { address: "0x4444444444444444444444444444444444444444", xp: "210", games: 2, claimed: 0, firstSeen: NOW - 86400 },
    { address: "0x5555555555555555555555555555555555555555", xp: "90", games: 1, claimed: 0, firstSeen: null },
  ],
  you: { address: ME, xp: "640", games: 4, claimed: 1, firstSeen: NOW - 3 * 86400, rank: 3 },
};

/** Play-screen chip states, same fixtures as the card. */
function chipFixture(state: State) {
  const nowSec = NOW;
  switch (state) {
    case "chip-progress":
      return dailyChipState({ verified: true, progress: progress({ gamesToday: 3n }), claimable: none, nowSec });
    case "chip-claim":
      return dailyChipState({ verified: true, progress: progress({ gamesToday: 7n, earnedToday: 1n, rewardsPaidToday: 1n }), claimable: { count: 1n, amount: 25n * WEI, oldestExpiry: BigInt(NOW + 6 * 86400) }, nowSec });
    case "chip-done":
      return dailyChipState({ verified: true, progress: progress({ gamesToday: 28n, earnedToday: 4n, claimedToday: 4n, rewardsPaidToday: 4n }), claimable: none, nowSec });
    default:
      return null;
  }
}

/** Slow-load fixture: a 1400px spacer above the card, and the card's data arrives after 3 s. Tests the #daily-rewards landing. */
function SlowCard({ ready }: { ready: boolean }) {
  useScrollToAnchorWhenReady("daily-rewards", ready);
  return (
    <div style={{ maxWidth: 390, margin: "0 auto" }}>
      <div style={{ height: 1400 }} aria-hidden="true" />
      {ready ? (
        <DailyRewardsCardView
          view={claimView({ verified: true, progress: progress({ earnedToday: 2n, rewardsPaidToday: 2n, gamesToday: 14n }), claimable: twoWaiting, nowSec: NOW })}
          claim={idle} isEmail={false} canClaim now={NOW_MS} onClaim={() => {}} onVerify={() => {}}
        />
      ) : (
        <div id="daily-rewards" className="dr-card" style={{ minHeight: 220 }}>Loading your rewards…</div>
      )}
      <div style={{ height: 1200 }} aria-hidden="true" />
    </div>
  );
}

export default function CardPreviewClient() {
  const [state, setState] = useState<State>("card-waiting");
  const [slowReady, setSlowReady] = useState(false);
  useEffect(() => {
    if (state !== "card-slow") return;
    setSlowReady(false);
    const t = setTimeout(() => setSlowReady(true), 3000);
    return () => clearTimeout(t);
  }, [state]);
  // Read ?state= after mount so the server and first client render match.
  useEffect(() => {
    const s = new URLSearchParams(window.location.search).get("state");
    if ((STATES as readonly string[]).includes(s ?? "")) setState(s as State);
  }, []);

  const cardFixture = () => {
    const nowSec = NOW;
    switch (state) {
      case "card-unverified":
        return { view: claimView({ verified: false, progress: null, claimable: null, nowSec }), claim: idle };
      case "card-waiting":
        return { view: claimView({ verified: true, progress: progress({ earnedToday: 2n, rewardsPaidToday: 2n, gamesToday: 14n }), claimable: twoWaiting, nowSec }), claim: idle };
      case "card-pool-low": {
        const c = claimErrorCopy("execution reverted: PoolBalanceLow");
        return {
          view: claimView({ verified: true, progress: progress({ earnedToday: 2n, rewardsPaidToday: 2n, gamesToday: 14n }), claimable: twoWaiting, nowSec }),
          claim: { status: "error" as const, error: c.text, verify: false, claimed: null },
        };
      }
      case "card-verify": {
        const c = claimErrorCopy("reverted: NotVerifiedHuman");
        return {
          view: claimView({ verified: true, progress: progress({ earnedToday: 2n, rewardsPaidToday: 2n, gamesToday: 14n }), claimable: twoWaiting, nowSec }),
          claim: { status: "error" as const, error: c.text, verify: !!c.verify, claimed: null },
        };
      }
      case "card-claimed":
        return { view: claimView({ verified: true, progress: progress({ earnedToday: 2n, claimedToday: 1n, rewardsPaidToday: 2n, gamesToday: 9n }), claimable: none, nowSec }), claim: idle };
      case "card-success":
        return {
          view: claimView({ verified: true, progress: progress({ earnedToday: 2n, claimedToday: 2n, rewardsPaidToday: 2n, gamesToday: 14n }), claimable: none, nowSec }),
          claim: { status: "claimed" as const, error: null, verify: false, claimed: { count: 2, amountG: 50 } },
        };
      case "card-all":
        return { view: claimView({ verified: true, progress: progress({ earnedToday: 4n, claimedToday: 4n, rewardsPaidToday: 4n, gamesToday: 28n }), claimable: none, nowSec }), claim: idle };
      case "card-nothing":
        return { view: claimView({ verified: true, progress: progress({ gamesToday: 3n }), claimable: none, nowSec }), claim: idle };
      default:
        return null;
    }
  };

  const fixture = cardFixture();
  const chip = chipFixture(state);
  return (
    <main className="feel-preview">
      <nav className="feel-preview__nav" aria-label="States">
        {STATES.map((s) => <a key={s} href={`?state=${s}`} aria-current={s === state ? "page" : undefined}>{s}</a>)}
      </nav>
      {state === "card-slow" && <SlowCard ready={slowReady} />}
      {chip && (
        <div style={{ maxWidth: 390, margin: "0 auto 16px" }}>
          <DailyChipView state={chip} address={ME} onOpenJourney={() => {}} />
        </div>
      )}
      {fixture ? (
        <div style={{ maxWidth: 390, margin: "0 auto" }}>
          <DailyRewardsCardView
            view={fixture.view}
            claim={fixture.claim}
            isEmail={false}
            canClaim
            now={NOW_MS}
            onClaim={() => {}}
            onVerify={() => {}}
          />
        </div>
      ) : state === "board-today" ? (
        <div style={{ maxWidth: 390, margin: "0 auto" }}>
          <LeaderboardTodayView data={TODAY} address={ME} now={NOW_MS} />
        </div>
      ) : null}
    </main>
  );
}
