"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { Hash } from "viem";
import {
  marginText, outcomeFor, perspectiveOf, timeLeftText, type PublicChallenge, type SideOutcome,
} from "../lib/challenges";
import { useCreateChallenge, useProfileChallenges, type AcceptState } from "../hooks/useChallenges";

/**
 * Challenge UI: the "Challenge a friend" card after a submitted game, the banner above the board
 * while a challenge is open, the challenge card on /challenge/<id>, and the profile's Challenges list.
 */

/**
 * A player's username, or the same "Player-XXXX" name the leaderboard gives players without one
 * (Leaderboard.tsx generatedName; not imported, because that module loads the wallet SDKs).
 */
export const nameOf = (address: string, names: Record<string, string>) =>
  names[address.toLowerCase()] ?? `Player-${address.slice(-4).toUpperCase()}`;
const fmt = (n: number) => n.toLocaleString("en-US");

/** Re-renders every 30 s so countdowns stay current. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

// ── after a submitted game ──────────────────────────────────────────────────────

/** Offers a link that challenges a friend to beat the game just submitted (`gameTx`). */
export function ChallengeShareCard({ gameTx, score }: { gameTx: Hash; score: number }) {
  const { state, create, reset } = useCreateChallenge();
  const [copied, setCopied] = useState(false);
  // A new game, a new offer.
  useEffect(() => { reset(); setCopied(false); }, [gameTx, reset]);

  const link = state.status === "created" ? `${window.location.origin}${state.path}` : null;
  const share = async () => {
    if (!link) return;
    const text = `Can you beat my ${fmt(score)} on BlockSlide? Same board, 48 hours.`;
    if (navigator.share) {
      try { await navigator.share({ title: "BlockSlide challenge", text, url: link }); return; } catch { /* fall back to copy */ }
    }
    setCopied(await copy(link));
  };

  return (
    <div className="challenge-share" aria-label="Challenge a friend">
      {state.status !== "created" ? (
        <>
          <p className="challenge-share__text">Challenge a friend to beat <strong>{fmt(score)}</strong> on this exact board. They get 48 hours.</p>
          <button
            type="button"
            className="btn btn--block challenge-share__btn"
            onClick={() => create(gameTx)}
            disabled={state.status === "signing" || state.status === "creating"}
          >
            {state.status === "signing" ? "Confirm in your wallet…" : state.status === "creating" ? "Creating link…" : "Challenge a friend"}
          </button>
          {state.status === "signing" && <p className="challenge-share__note" role="status">It&apos;s a free signature: no transaction, no gas.</p>}
          {state.status === "error" && <p className="challenge-share__note challenge-share__note--error" role="alert">{state.message}</p>}
        </>
      ) : (
        <>
          <p className="challenge-share__text">Your challenge is ready. Send it to one friend: the first to start it takes it.</p>
          <div className="profile2__link">
            <span className="profile2__link-text" title={link ?? ""}>{link}</span>
            <button type="button" className="profile2__link-copy" onClick={async () => setCopied(await copy(link ?? ""))}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <button type="button" className="btn btn--primary btn--block" onClick={share}>Share challenge</button>
        </>
      )}
    </div>
  );
}

// ── the challenge itself ────────────────────────────────────────────────────────

const STATUS_LABEL: Record<PublicChallenge["status"], string> = {
  open: "Open", accepted: "In play", challenger_won: "Finished", opponent_won: "Finished", tied: "Finished", expired: "Expired",
};

/** Headline for whoever is looking. */
export function challengeHeadline(c: PublicChallenge, names: Record<string, string>, me: string | null | undefined): string {
  const who = perspectiveOf(c, me);
  const challenger = nameOf(c.challenger, names);
  const opponent = c.opponent ? nameOf(c.opponent, names) : null;
  if (c.result && opponent) {
    if (c.status === "tied") return `${challenger} and ${opponent} tied`;
    const winner = c.status === "opponent_won" ? opponent : challenger;
    if (who !== "viewer") return marginText(c, who) === null ? `${winner} won` : `You ${marginText(c, who)!.toLowerCase()}`;
    return `${winner} won`;
  }
  if (c.status === "expired") return "This challenge has expired";
  if (who === "challenger") return c.opponent ? `${opponent} is playing your challenge` : "Waiting for a friend to play";
  if (who === "opponent") return `Beat ${challenger}'s ${fmt(c.score)}`;
  if (c.opponent) return `${opponent} is playing this challenge`;
  return `${challenger} challenges you: beat ${fmt(c.score)}`;
}

/** The two scores side by side. */
export function ChallengeScores({ c, names }: { c: PublicChallenge; names: Record<string, string> }) {
  return (
    <div className="challenge-scores">
      <div className="challenge-scores__side">
        <span className="kicker">{nameOf(c.challenger, names)}</span>
        <strong className="challenge-scores__score">{fmt(c.score)}</strong>
        <span className="challenge-scores__tile">Best tile {fmt(c.highestTile)}</span>
      </div>
      <span className="challenge-scores__vs" aria-hidden="true">vs</span>
      <div className="challenge-scores__side">
        <span className="kicker">{c.opponent ? nameOf(c.opponent, names) : "Friend"}</span>
        <strong className="challenge-scores__score">{c.result ? fmt(c.result.score) : "?"}</strong>
        <span className="challenge-scores__tile">{c.result ? `Best tile ${fmt(c.result.highestTile)}` : c.opponent ? "Playing" : "Not started"}</span>
      </div>
    </div>
  );
}

/** Whether `me` can still start this challenge. */
export function canPlay(c: PublicChallenge, me: string | null | undefined, now: number = Date.now()): boolean {
  if (c.result || now > c.expiresAt) return false;
  const who = perspectiveOf(c, me);
  if (who === "challenger") return false;
  return !c.opponent || who === "opponent";
}

/** The card on /challenge/<id>. */
export function ChallengeCard({ c, names, me, linkChanged, action }: {
  c: PublicChallenge; names: Record<string, string>; me: string | null | undefined; linkChanged: boolean; action: ReactNode;
}) {
  const now = useNow();
  const live = !c.result && now <= c.expiresAt;
  return (
    <section className="card challenge-card" aria-label="Challenge">
      <header className="challenge-card__head">
        <span className="kicker kicker--green">1 vs 1 challenge</span>
        <span className={`challenge-chip challenge-chip--${c.status}`}>{STATUS_LABEL[c.status]}</span>
      </header>
      <h1 className="challenge-card__title">{challengeHeadline(c, names, me)}</h1>
      <ChallengeScores c={c} names={names} />
      <p className="challenge-card__meta">
        {live ? `Same board, same tiles. ${timeLeftText(c.expiresAt, now)}.` : c.result ? `Played ${new Date(c.result.at).toLocaleString()}.` : "Nobody finished it in time."}
      </p>
      {linkChanged && <p className="challenge-card__warn" role="status">This link was edited. The challenge above is the real one.</p>}
      {action}
      <p className="challenge-card__fine">
        Both games are on Celo:{" "}
        <a href={`https://celoscan.io/tx/${c.gameTx}`} target="_blank" rel="noreferrer">challenger&apos;s game</a>
        {c.result && <> · <a href={`https://celoscan.io/tx/${c.result.tx}`} target="_blank" rel="noreferrer">friend&apos;s game</a></>}
        . A challenge game counts as a normal game too.
      </p>
    </section>
  );
}

// ── above the board ─────────────────────────────────────────────────────────────

/** Shown on the game screen while a challenge is open from a link. */
export function ChallengeBanner({ c, names, me, onChallengeBoard, acceptState, acceptMessage, starting, onPlay, onClose }: {
  c: PublicChallenge; names: Record<string, string>; me: string | null | undefined; onChallengeBoard: boolean;
  acceptState: AcceptState; acceptMessage: string | null; starting: boolean; onPlay: () => void;
  /** Absent while the challenge game is unfinished: closing then could lose the result. */
  onClose?: () => void;
}) {
  const now = useNow();
  const playable = canPlay(c, me, now);
  let line: string;
  if (c.result) line = challengeHeadline(c, names, me);
  else if (!me) line = `${nameOf(c.challenger, names)} challenges you to beat ${fmt(c.score)}. Sign in to play.`;
  else if (onChallengeBoard) line = `Challenge on: beat ${fmt(c.score)}. ${timeLeftText(c.expiresAt, now)}.`;
  else line = challengeHeadline(c, names, me) + (playable ? `. ${timeLeftText(c.expiresAt, now)}.` : ".");
  return (
    <div className="challenge-banner" role="status">
      <div className="challenge-banner__text">
        <span className="kicker kicker--green">Challenge</span>
        <span>{line}</span>
        {acceptState === "taken" && <span className="challenge-banner__note">{acceptMessage ?? "Someone else took this challenge first."} Your game still counts as a normal game.</span>}
        {acceptState === "error" && acceptMessage && <span className="challenge-banner__note">{acceptMessage}</span>}
      </div>
      <div className="challenge-banner__actions">
        {playable && me && !onChallengeBoard && (
          <button type="button" className="btn btn--sm btn--primary" onClick={onPlay} disabled={starting}>
            {starting ? "Starting…" : "Play this challenge"}
          </button>
        )}
        <a className="btn btn--sm btn--tertiary challenge-card__link" href={`/challenge/${c.id}`}>Details</a>
        {onClose && <button type="button" className="challenge-banner__close" onClick={onClose} aria-label="Close challenge">×</button>}
      </div>
    </div>
  );
}

// ── profile ─────────────────────────────────────────────────────────────────────

const OUTCOME_LABEL: Record<SideOutcome, string> = {
  won: "Won", lost: "Lost", tied: "Tie", waiting: "Waiting", playing: "In play", expired: "Expired",
};

/** One row from the profile owner's side. */
export function profileRow(c: PublicChallenge, owner: string, names: Record<string, string>, now: number = Date.now()) {
  const side = perspectiveOf(c, owner) === "opponent" ? "opponent" : "challenger";
  const other = side === "challenger" ? c.opponent : c.challenger;
  const outcome = outcomeFor(c, side, now);
  const mine = side === "challenger" ? c.score : c.result?.score ?? null;
  const theirs = side === "challenger" ? c.result?.score ?? null : c.score;
  return {
    id: c.id,
    versus: other ? nameOf(other, names) : "Open challenge",
    versusAddress: other,
    outcome,
    label: OUTCOME_LABEL[outcome],
    scores: `${mine === null ? "–" : fmt(mine)} vs ${theirs === null ? "–" : fmt(theirs)}`,
    when: new Date(c.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" }),
    role: side === "challenger" ? "Sent" : "Received",
  };
}

/** The profile's Challenges card: the wallet's recent challenges, from its side. */
export function ChallengesCard({ address }: { address: string }) {
  const { data, isLoading, isError } = useProfileChallenges(address);
  const now = useNow();
  const rows = (data?.challenges ?? []).map((c) => profileRow(c, address, data?.names ?? {}, now));
  return (
    <section className="card profile2__runs profile2__challenges" aria-label="Challenges">
      <h2 className="card__title profile2__runs-title">Challenges</h2>
      <div className="profile2__table-wrap">
        <table className="profile2__table">
          <thead>
            <tr><th scope="col">Date</th><th scope="col">Versus</th><th scope="col">Result</th><th scope="col">Scores</th></tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr><td colSpan={4} className="profile2__runs-empty">Loading challenges…</td></tr>
            ) : isError ? (
              <tr><td colSpan={4} className="profile2__runs-empty">Challenges can&apos;t be loaded right now.</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={4} className="profile2__runs-empty"><strong>No challenges yet.</strong> After a game, tap Challenge a friend to send one.</td></tr>
            ) : rows.map((r) => (
              <tr key={r.id}>
                <td>{r.when} <span className="profile2__challenge-role">{r.role}</span></td>
                <td>{r.versusAddress ? <a href={`/profile/${r.versusAddress}`}>{r.versus}</a> : r.versus}</td>
                <td><a href={`/challenge/${r.id}`} className={`challenge-chip challenge-chip--${r.outcome}`}>{r.label}</a></td>
                <td>{r.scores}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
