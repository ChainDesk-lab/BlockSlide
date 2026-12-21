"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { isNewPlayer, resetsIn } from "../lib/rewardsV8";
import { resetTimeLabel } from "../lib/resetTime";
import type { TodayResponse } from "../lib/leaderboardToday";

export type LeaderboardScope = "today" | "overall";

/** Today / Overall switch. The choice is remembered on this device. */
export function ScopeToggle({ scope, onChange }: { scope: LeaderboardScope; onChange: (s: LeaderboardScope) => void }) {
  return (
    <div className="lb-scope" role="group" aria-label="Leaderboard period">
      {(["today", "overall"] as const).map((s) => (
        <button
          key={s}
          type="button"
          className={`lb-scope__btn${scope === s ? " lb-scope__btn--on" : ""}`}
          aria-pressed={scope === s}
          onClick={() => onChange(s)}
        >
          {s === "today" ? "Today" : "Overall"}
        </button>
      ))}
    </div>
  );
}

const SCOPE_KEY = "leaderboard-scope";

/** Reads the saved choice after mount (localStorage is not available during render). */
export function useSavedScope(): [LeaderboardScope, (s: LeaderboardScope) => void] {
  const [scope, setScope] = useState<LeaderboardScope>("overall");
  useEffect(() => {
    try {
      const v = window.localStorage.getItem(SCOPE_KEY);
      if (v === "today" || v === "overall") setScope(v);
    } catch {
      // Storage can be blocked; the default stays.
    }
  }, []);
  const choose = (s: LeaderboardScope) => {
    setScope(s);
    try { window.localStorage.setItem(SCOPE_KEY, s); } catch { /* ignore */ }
  };
  return [scope, choose];
}

async function fetchToday(address: string | null | undefined): Promise<TodayResponse> {
  const qs = address ? `?address=${encodeURIComponent(address)}` : "";
  const res = await fetch(`/api/leaderboard/today${qs}`);
  const body = (await res.json()) as TodayResponse;
  if (!res.ok) throw new Error(body.error ?? `Today's leaderboard returned ${res.status}`);
  return body;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Live Today list: fetches /api/leaderboard/today and renders LeaderboardTodayView. */
export default function LeaderboardToday({ address }: { address: string | null | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const { data, isLoading, isError } = useQuery({
    queryKey: ["leaderboard", "today", address ?? null],
    queryFn: () => fetchToday(address),
    refetchInterval: 60_000,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });

  if (isLoading) return <p className="leaderboard__empty">Loading today…</p>;
  if (isError && !data) return <p className="leaderboard__empty">Today's leaderboard is unavailable right now. Please try again in a few minutes.</p>;
  if (!data) return null;
  return <LeaderboardTodayView data={data} address={address} now={now} />;
}

/** Pure view of today's leaderboard: pinned row for the signed-in player, the list, and the reset countdown. */
export function LeaderboardTodayView({ data, address, now }: { data: TodayResponse; address: string | null | undefined; now: number }) {
  const nowSec = Math.floor(now / 1000);
  const mine = data.you;
  const reset = resetsIn(now);

  return (
    <div className="lbt">
      <p className="lbt__reset">{reset} · Resets at {resetTimeLabel(new Date(now))}</p>

      {address && (
        <div className="lbt__pinned" aria-label="Your position today">
          {mine ? (
            <>
              <span className="lbt__rank">#{mine.rank}</span>
              <span className="lbt__who">You{isNewPlayer(mine.firstSeen, nowSec) && <span className="lbt__new">New</span>}</span>
              <span className="lbt__xp">{Number(mine.xp).toLocaleString()} XP</span>
              <span className="lbt__games">{mine.games} {mine.games === 1 ? "game" : "games"}</span>
              <span className="lbt__claimed">{mine.claimed} claimed</span>
            </>
          ) : (
            <span className="lbt__who">You haven’t played today yet</span>
          )}
        </div>
      )}

      {!data.complete && (
        <p className="lbt__note">Still counting today’s games. The list may be short for a moment.</p>
      )}

      {data.entries.length === 0 ? (
        <p className="leaderboard__empty">No games yet today. Be the first.</p>
      ) : (
        <ol className="lbt__list">
          {data.entries.map((e, i) => {
            const isMe = !!address && e.address === address.toLowerCase();
            return (
              <li key={e.address} className={`lbt__row${isMe ? " lbt__row--me" : ""}`}>
                <span className="lbt__rank">{i + 1}</span>
                <span className="lbt__who">
                  <span className="lbt__addr">{short(e.address)}</span>
                  {isNewPlayer(e.firstSeen, nowSec) && <span className="lbt__new">New</span>}
                </span>
                <span className="lbt__xp">{Number(e.xp).toLocaleString()} XP</span>
                <span className="lbt__games">{e.games} {e.games === 1 ? "game" : "games"}</span>
                <span className="lbt__claimed">{e.claimed} claimed</span>
              </li>
            );
          })}
        </ol>
      )}
      {data.totalPlayers > data.entries.length && (
        <p className="lbt__note">Showing the top {data.entries.length} of {data.totalPlayers.toLocaleString()} players today.</p>
      )}
    </div>
  );
}
