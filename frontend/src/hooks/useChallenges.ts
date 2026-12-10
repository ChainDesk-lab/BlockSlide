import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keccak256, type Hash, type Hex } from "viem";
import { useAuth } from "../auth/AuthContext";
import { useSigner } from "./useSigner";
import { getUserStorage, removeUserStorage, setUserStorage } from "../lib/unifiedStorage";
import {
  BYTES32_RE, ID_RE, addPending, challengeCreateMessage, isRetryable, parsePending, prunePending,
  type PendingResult, type PublicChallenge,
} from "../lib/challenges";

/**
 * Challenges on the client: read one, list a profile's, create one from a submitted game, and (while
 * a challenge game is played) register the friend as opponent and report the result. Server:
 * app/api/challenges. Design: docs/design/CHALLENGES.md.
 */

export interface ChallengeReply { challenge: PublicChallenge; names: Record<string, string> }
interface ApiError { code?: string; message?: string }

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as T & ApiError;
  if (!res.ok) throw Object.assign(new Error(json.message ?? `Challenges API returned ${res.status}`), { status: res.status, code: json.code });
  return json;
}

const challengeKey = (id: string | null) => ["challenge", id];

/** One challenge. Refreshes every 20 s while it can still change. */
export function useChallenge(id: string | null) {
  return useQuery({
    queryKey: challengeKey(id),
    queryFn: () => getJson<ChallengeReply>(`/api/challenges/${id}`),
    enabled: !!id,
    staleTime: 10_000,
    retry: (n, e) => n < 2 && (e as { status?: number }).status !== 404,
    refetchInterval: (q) => {
      const s = q.state.data?.challenge.status;
      return s === "open" || s === "accepted" ? 20_000 : false;
    },
  });
}

/** A wallet's recent challenges (as challenger or opponent), for its profile. */
export function useProfileChallenges(address: string | null | undefined) {
  return useQuery({
    queryKey: ["challenges", address?.toLowerCase()],
    queryFn: () => getJson<{ challenges: PublicChallenge[]; names: Record<string, string> }>(`/api/challenges?address=${address}`),
    enabled: !!address,
    staleTime: 30_000,
    retry: 1,
  });
}

export type CreateState =
  | { status: "idle" } | { status: "signing" } | { status: "creating" }
  | { status: "created"; path: string; challenge: PublicChallenge }
  | { status: "error"; message: string };

const isUserRejection = (e: unknown) => {
  const err = e as { code?: number; name?: string; message?: string } | null;
  return err?.code === 4001 || err?.name === "UserRejectedRequestError" || /user (rejected|denied|cancel)|rejected the request|cancelled|canceled/i.test(err?.message ?? "");
};

/** Creates a challenge from the player's submitted game (`gameTx`). The wallet signs a free message. */
export function useCreateChallenge() {
  const { address } = useAuth();
  const { signer } = useSigner();
  const [state, setState] = useState<CreateState>({ status: "idle" });
  const queryClient = useQueryClient();

  const create = useCallback(async (gameTx: Hash) => {
    if (!address || !signer?.account) { setState({ status: "error", message: "Your wallet isn't ready yet. Try again in a moment." }); return; }
    const issuedAt = new Date().toISOString();
    setState({ status: "signing" });
    let signature: Hex;
    try {
      signature = await signer.signMessage({ account: signer.account, message: challengeCreateMessage(address, gameTx, issuedAt) });
    } catch (e) {
      setState(isUserRejection(e) ? { status: "idle" } : { status: "error", message: "Couldn't sign with your wallet. Please try again." });
      return;
    }
    setState({ status: "creating" });
    // The game may still be confirming on the server's node: retry briefly when it says so.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch("/api/challenges", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address, gameTx, issuedAt, signature }),
        });
        const json = (await res.json().catch(() => ({}))) as { challenge?: PublicChallenge; path?: string } & ApiError;
        if (res.ok && json.challenge && json.path) {
          setState({ status: "created", path: json.path, challenge: json.challenge });
          queryClient.invalidateQueries({ queryKey: ["challenges", address.toLowerCase()] });
          return;
        }
        if (!isRetryable(res.status, json.code) || attempt === 3) {
          setState({ status: "error", message: json.message ?? "Couldn't create the challenge. Please try again." });
          return;
        }
      } catch {
        if (attempt === 3) { setState({ status: "error", message: "Couldn't reach BlockSlide. Check your connection and try again." }); return; }
      }
      await new Promise((r) => setTimeout(r, 3_000));
    }
  }, [address, signer, queryClient]);

  const reset = useCallback(() => setState({ status: "idle" }), []);
  return { state, create, reset };
}

// ── playing a challenge ─────────────────────────────────────────────────────────

const PENDING_KEY = "challenge_results_pending";
const ACTIVE_KEY = "challenge_active";

/**
 * The challenge this wallet is playing, kept on the device from "Play this challenge" until the
 * player closes it or starts an ordinary game, so moving between tabs (which drops the URL's
 * ?challenge=) doesn't lose it.
 */
export interface ActiveChallenge { id: string; seed: Hex }
export function readActiveChallenge(address: string | null | undefined): ActiveChallenge | null {
  if (!address) return null;
  try {
    const v = JSON.parse(getUserStorage(address, ACTIVE_KEY) ?? "null") as ActiveChallenge | null;
    return v && ID_RE.test(v.id) && BYTES32_RE.test(v.seed) ? v : null;
  } catch {
    return null;
  }
}
export function writeActiveChallenge(address: string | null | undefined, value: ActiveChallenge | null) {
  if (!address) return;
  if (value) setUserStorage(address, ACTIVE_KEY, JSON.stringify(value));
  else removeUserStorage(address, ACTIVE_KEY);
}

async function postResult(p: PendingResult): Promise<{ status: number | null; code?: string; challenge?: PublicChallenge }> {
  try {
    const res = await fetch(`/api/challenges/${p.id}/result`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ txHash: p.txHash }),
    });
    const json = (await res.json().catch(() => ({}))) as { challenge?: PublicChallenge } & ApiError;
    return { status: res.status, code: json.code, challenge: json.challenge };
  } catch {
    return { status: null };
  }
}

export type AcceptState = "idle" | "accepting" | "accepted" | "taken" | "error";

/**
 * While the player has a challenge open in the game:
 *  - once their on-chain session uses the challenge seed, registers them as the opponent;
 *  - when a game on that seed is submitted ("scoreSubmitted"), reports it as the result.
 * Results not yet acknowledged are kept on the device (per wallet, up to 72 hours) and re-sent each
 * time the app opens, so a closed tab or a dropped connection doesn't lose them.
 */
export function useChallengePlay({ challenge, active, gameSeed, sessionSeedHash }: {
  /** The challenge as last read from the server (null while loading or unavailable). */
  challenge: PublicChallenge | null;
  /** The challenge this wallet is playing, as stored on the device (see activeChallenge below). */
  active: ActiveChallenge | null;
  /** The seed of the game on the board. */
  gameSeed: string | null;
  /** The live on-chain session's seed hash, if any. */
  sessionSeedHash: string | null | undefined;
}) {
  const { address } = useAuth();
  const queryClient = useQueryClient();
  const [acceptState, setAcceptState] = useState<AcceptState>("idle");
  const [acceptMessage, setAcceptMessage] = useState<string | null>(null);
  const [reported, setReported] = useState<PublicChallenge | null>(null);
  const flushing = useRef(false);

  const me = address?.toLowerCase() ?? null;
  const challengeHash = challenge ? keccak256(challenge.seed as Hex) : null;
  // Uses the stored seed, so a result is still caught when the server can't be read right now.
  const onChallengeBoard = !!active && !!gameSeed && gameSeed.toLowerCase() === active.seed.toLowerCase();

  // Re-send results this device hasn't had acknowledged yet.
  const flush = useCallback(async () => {
    if (!address || flushing.current) return;
    flushing.current = true;
    try {
      let pending = prunePending(parsePending(getUserStorage(address, PENDING_KEY)));
      for (const p of [...pending]) {
        const r = await postResult(p);
        if (r.challenge) {
          queryClient.setQueryData(challengeKey(p.id), (old: { names?: Record<string, string> } | undefined) => ({ challenge: r.challenge, names: old?.names ?? {} }));
          if (active?.id === p.id) setReported(r.challenge);
        }
        if (!isRetryable(r.status, r.code)) pending = pending.filter((q) => q !== p);
      }
      setUserStorage(address, PENDING_KEY, JSON.stringify(pending));
      queryClient.invalidateQueries({ queryKey: ["challenges", address.toLowerCase()] });
    } finally {
      flushing.current = false;
    }
  }, [address, active?.id, queryClient]);

  useEffect(() => { flush(); }, [flush]);

  // Report a submitted game on the challenge seed.
  useEffect(() => {
    if (!address || !active) return;
    const onSubmitted = (e: Event) => {
      const txHash = (e as CustomEvent<{ txHash?: Hash }>).detail?.txHash;
      if (!txHash || !onChallengeBoard) return;
      const list = addPending(parsePending(getUserStorage(address, PENDING_KEY)), { id: active.id, txHash, at: Date.now() });
      setUserStorage(address, PENDING_KEY, JSON.stringify(list));
      // Give the server's node a moment to see the block, then report (and retry for a minute).
      let tries = 0;
      const attempt = async () => {
        await flush();
        const left = parsePending(getUserStorage(address, PENDING_KEY)).some((p) => p.txHash === txHash);
        if (left && ++tries < 6) setTimeout(attempt, 10_000);
      };
      setTimeout(attempt, 2_000);
    };
    window.addEventListener("scoreSubmitted", onSubmitted);
    return () => window.removeEventListener("scoreSubmitted", onSubmitted);
  }, [address, active, onChallengeBoard, flush]);

  // Register as the opponent once the chain shows the session on the challenge seed.
  useEffect(() => {
    if (!challenge || !me || !challengeHash || me === challenge.challenger) return;
    if (challenge.opponent === me) { setAcceptState("accepted"); return; }
    if (challenge.opponent || challenge.status !== "open") return;
    if (!sessionSeedHash || sessionSeedHash.toLowerCase() !== challengeHash.toLowerCase()) return;
    let cancelled = false;
    (async () => {
      setAcceptState("accepting");
      for (let attempt = 0; attempt < 6 && !cancelled; attempt++) {
        try {
          const res = await fetch(`/api/challenges/${challenge.id}/accept`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: me }),
          });
          const json = (await res.json().catch(() => ({}))) as { challenge?: PublicChallenge } & ApiError;
          if (cancelled) return;
          if (res.ok && json.challenge) {
            setAcceptState("accepted");
            queryClient.setQueryData(challengeKey(challenge.id), (old: { names?: Record<string, string> } | undefined) => ({ challenge: json.challenge, names: old?.names ?? {} }));
            return;
          }
          if (!isRetryable(res.status, json.code)) {
            setAcceptState(json.code === "taken" ? "taken" : "error");
            setAcceptMessage(json.message ?? null);
            return;
          }
        } catch { /* retry */ }
        await new Promise((r) => setTimeout(r, 5_000));
      }
      if (!cancelled) { setAcceptState("error"); setAcceptMessage("Couldn't register you for this challenge yet. Your game is safe; the result is sent when you submit."); }
    })();
    return () => { cancelled = true; };
  }, [challenge, me, challengeHash, sessionSeedHash, queryClient]);

  return { acceptState, acceptMessage, reported, onChallengeBoard };
}
