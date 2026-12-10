"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Hex } from "viem";
import { useAuth } from "../../../src/auth/AuthContext";
import { useChallenge } from "../../../src/hooks/useChallenges";
import { ChallengeCard, canPlay } from "../../../src/components/Challenges";
import { ID_RE, challengePath, linkWasChanged, perspectiveOf } from "../../../src/lib/challenges";

/** /challenge/<id>: the challenge, its result, and the way into the game. */
export default function ChallengeView({ id, claims }: { id: string; claims: { seed: Hex | null; score: number | null } }) {
  const router = useRouter();
  const { address } = useAuth();
  const valid = ID_RE.test(id);
  const { data, error, isLoading } = useChallenge(valid ? id : null);
  const [copied, setCopied] = useState(false);
  const status = (error as { status?: number } | null)?.status;

  if (!valid || status === 404) {
    return (
      <div className="page challenge-page">
        <section className="card challenge-card">
          <h1 className="challenge-card__title">There&apos;s no challenge at this link</h1>
          <p className="challenge-card__meta">Check the link, or ask your friend to send it again.</p>
          <a className="btn btn--primary" href="/?tab=game">Play BlockSlide</a>
        </section>
      </div>
    );
  }
  if (isLoading) {
    return <div className="page challenge-page"><section className="card challenge-card"><p className="challenge-card__meta">Loading the challenge…</p></section></div>;
  }
  if (!data) {
    return (
      <div className="page challenge-page">
        <section className="card challenge-card">
          <h1 className="challenge-card__title">{claims.score !== null ? `Beat ${claims.score.toLocaleString("en-US")}` : "A BlockSlide challenge"}</h1>
          <p className="challenge-card__meta">Challenges can&apos;t be loaded right now, so this one can&apos;t be played yet. Please try again in a few minutes.</p>
        </section>
      </div>
    );
  }

  const c = data.challenge;
  const me = address?.toLowerCase() ?? null;
  const mine = perspectiveOf(c, me) === "challenger";
  const link = typeof window !== "undefined" ? `${window.location.origin}${challengePath(c)}` : "";
  const action = canPlay(c, me) ? (
    <button type="button" className="btn btn--primary btn--block" onClick={() => router.push(`/?tab=game&challenge=${c.id}`)}>
      {me ? "Play this challenge" : "Sign in to play"}
    </button>
  ) : mine && !c.opponent && !c.result && Date.now() <= c.expiresAt ? (
    <div className="profile2__link">
      <span className="profile2__link-text" title={link}>{link}</span>
      <button type="button" className="profile2__link-copy" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); } catch { /* ignore */ } }}>
        {copied ? "Copied" : "Copy link"}
      </button>
    </div>
  ) : (
    <a className="btn btn--tertiary btn--block challenge-card__link" href="/?tab=game">Play BlockSlide</a>
  );

  return (
    <div className="page challenge-page">
      <ChallengeCard c={c} names={data.names} me={me} linkChanged={linkWasChanged(c, claims)} action={action} />
    </div>
  );
}
