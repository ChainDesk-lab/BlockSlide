/**
 * 1-vs-1 challenges (no stakes): the rules, as pure functions. Design: docs/design/CHALLENGES.md.
 *
 * A challenge is one player's submitted game, offered to one friend: the friend plays the same seed
 * and the higher score wins. Every fact in a record is checked against Celo before it is stored
 * (challengeChain.ts); Redis (challengeStore.ts) only indexes them. Nothing here touches the network.
 */
import { keccak256, type Address, type Hash, type Hex } from "viem";

/** A challenge can be accepted and finished for this long after it is created. */
export const CHALLENGE_TTL_MS = 48 * 60 * 60 * 1000;
/** Challenges a wallet may create per RATE_WINDOW_MS. */
export const MAX_CREATES_PER_WINDOW = 20;
export const RATE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How many challenges a profile lists. */
export const PROFILE_LIMIT = 20;
/** The contract's SESSION_TIMEOUT: an on-chain session is live for this long after it starts. */
export const SESSION_TIMEOUT_MS = 2 * 60 * 60 * 1000;

export const ID_RE = /^[A-Za-z0-9_-]{12}$/;
export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
export const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

export interface ChallengeResult {
  score: number;
  highestTile: number;
  moveCount: number;
  tx: Hash;
  block: number;
  /** Block time, ms. */
  at: number;
}

export interface ChallengeRecord {
  v: 1;
  id: string;
  /** Lowercase. */
  challenger: Address;
  seed: Hex;
  score: number;
  highestTile: number;
  moveCount: number;
  /** The challenger's submitScore transaction, its block, and the block time (ms). */
  gameTx: Hash;
  gameBlock: number;
  gameAt: number;
  /** Server time, ms. */
  createdAt: number;
  expiresAt: number;
  /** Lowercase; set by accept (or by the first valid result). */
  opponent: Address | null;
  acceptedAt: number | null;
  result: ChallengeResult | null;
}

export type ChallengeStatus = "open" | "accepted" | "challenger_won" | "opponent_won" | "tied" | "expired";

/** Where a challenge stands at `now`. Derived, never stored. */
export function challengeStatus(c: ChallengeRecord, now: number = Date.now()): ChallengeStatus {
  if (c.result) {
    if (c.result.score > c.score) return "opponent_won";
    if (c.result.score < c.score) return "challenger_won";
    return "tied";
  }
  if (now > c.expiresAt) return "expired";
  return c.opponent ? "accepted" : "open";
}

/** Whether a game can still be recorded against this challenge at `now`. */
export const isLive = (c: ChallengeRecord, now: number = Date.now()): boolean => !c.result && now <= c.expiresAt;

// ── server: which game is the result ────────────────────────────────────────────

/** Block times have 1 s resolution and the server clock may drift; a game this long before creation still counts. */
export const CLOCK_SLACK_MS = 60_000;

/** A submitted game as read from Celo (challengeChain.SubmittedGame has this shape). */
export interface PlayedGame {
  /** Lowercase. */
  player: Address;
  /** Lowercase. */
  seed: Hex;
  score: number;
  highestTile: number;
  moveCount: number;
  tx: Hash;
  block: number;
  /** Block time, ms. */
  at: number;
}

export type GameVerdict =
  | { ok: true; record: ChallengeRecord; newOpponent: boolean; changed: boolean }
  | { ok: false; status: number; code: "wrong_seed" | "own_challenge" | "taken" | "too_early" | "expired" | "finished"; message: string };

/**
 * Whether `game` is this challenge's result, and the record with it. The device's report (POST …/result) and
 * the server's own scan of Celo (challengeScan.ts) both decide through this, so they can't disagree:
 * - the game is on the challenge seed, and not the challenger's own;
 * - it is the opponent's, if one is set; otherwise its player becomes the opponent;
 * - it finished between the challenge's creation (less CLOCK_SLACK_MS) and its expiry;
 * - the first such game in block order is the result: an earlier game by the same opponent replaces a later
 *   one that happened to be recorded first, and a later one is refused.
 */
export function applyGame(c: ChallengeRecord, game: PlayedGame): GameVerdict {
  if (game.seed.toLowerCase() !== c.seed.toLowerCase()) return { ok: false, status: 400, code: "wrong_seed", message: "That game wasn't played on this challenge's board." };
  const player = game.player.toLowerCase() as Address;
  if (player === c.challenger) return { ok: false, status: 403, code: "own_challenge", message: "The challenger's own games don't count as a result." };
  if (c.opponent && player !== c.opponent) return { ok: false, status: 409, code: "taken", message: "Someone else is playing this challenge." };
  if (game.at < c.createdAt - CLOCK_SLACK_MS) return { ok: false, status: 400, code: "too_early", message: "That game was played before this challenge was made." };
  if (game.at > c.expiresAt) return { ok: false, status: 410, code: "expired", message: "That game finished after the challenge expired. It still counts as a normal game." };
  if (c.result) {
    if (c.result.tx.toLowerCase() === game.tx.toLowerCase()) return { ok: true, record: c, newOpponent: false, changed: false };
    if (game.block >= c.result.block) return { ok: false, status: 409, code: "finished", message: "This challenge already has a result." };
  }
  const record: ChallengeRecord = {
    ...c,
    opponent: player,
    acceptedAt: c.acceptedAt ?? game.at,
    result: { score: game.score, highestTile: game.highestTile, moveCount: game.moveCount, tx: game.tx.toLowerCase() as Hash, block: game.block, at: game.at },
  };
  return { ok: true, record, newOpponent: !c.opponent, changed: true };
}

/**
 * Whether a game by `player` in `block` could still change this challenge's result, judged before its
 * transaction is read (the seed is only in the transaction). The scan reads only those transactions.
 */
export function couldTake(c: ChallengeRecord, player: string, block: number): boolean {
  const p = player.toLowerCase();
  if (p === c.challenger) return false;
  if (c.opponent && c.opponent !== p) return false;
  // The seed is public only from the challenger's own submitScore.
  if (block < c.gameBlock) return false;
  return !c.result || block < c.result.block;
}

/** How long after expiry a page view still asks the server to look for a result on Celo. */
export const SCAN_AFTER_EXPIRY_MS = 24 * 60 * 60 * 1000;

/** Whether reading this challenge should first let the server look on Celo for its result. */
export const wantsScan = (c: ChallengeRecord, now: number = Date.now()): boolean => !c.result && now <= c.expiresAt + SCAN_AFTER_EXPIRY_MS;

/** Accept and result requests: per client IP, and per challenge, per minute. */
export const REPORT_LIMITS = { windowMs: 60_000, perIp: 20, perChallenge: 30 } as const;

export type Perspective = "challenger" | "opponent" | "viewer";
export function perspectiveOf(c: ChallengeRecord, address: string | null | undefined): Perspective {
  const a = address?.toLowerCase();
  if (a && a === c.challenger) return "challenger";
  if (a && a === c.opponent) return "opponent";
  return "viewer";
}

/** The outcome from one side: what a profile row says. */
export type SideOutcome = "won" | "lost" | "tied" | "waiting" | "playing" | "expired";
export function outcomeFor(c: ChallengeRecord, side: "challenger" | "opponent", now: number = Date.now()): SideOutcome {
  const s = challengeStatus(c, now);
  switch (s) {
    case "tied": return "tied";
    case "expired": return "expired";
    case "open": return "waiting";
    case "accepted": return "playing";
    case "challenger_won": return side === "challenger" ? "won" : "lost";
    case "opponent_won": return side === "opponent" ? "won" : "lost";
  }
}

/** The message the challenger signs to create a challenge from one of their games. Free: no transaction. */
export function challengeCreateMessage(address: string, gameTx: string, issuedAt: string): string {
  return `BlockSlide: challenge a friend to beat my game\nWallet: ${address.toLowerCase()}\nGame: ${gameTx.toLowerCase()}\nIssued: ${issuedAt}`;
}

/** The path a challenge link points at. The seed and score ride along for previews and as a check. */
export function challengePath(c: Pick<ChallengeRecord, "id" | "seed" | "score">): string {
  return `/challenge/${c.id}?seed=${c.seed}&score=${c.score}`;
}

/** What a link claims, read from its query. Anything malformed reads as absent. */
export function parseLinkClaims(search: { seed?: string | string[] | null; score?: string | string[] | null }): { seed: Hex | null; score: number | null } {
  const one = (v: string | string[] | null | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  const seed = one(search.seed);
  const score = one(search.score);
  return {
    seed: seed && BYTES32_RE.test(seed) ? (seed.toLowerCase() as Hex) : null,
    score: score && /^\d{1,12}$/.test(score) ? Number(score) : null,
  };
}

/** True when the link's seed or score disagrees with the stored challenge (the stored one wins). */
export function linkWasChanged(c: Pick<ChallengeRecord, "seed" | "score">, claims: { seed: Hex | null; score: number | null }): boolean {
  return (claims.seed !== null && claims.seed !== c.seed.toLowerCase()) || (claims.score !== null && claims.score !== c.score);
}

/** A fresh challenge id: 12 URL-safe characters (72 bits). */
export function newChallengeId(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return Array.from(random(12), (b) => ALPHABET[b & 63]).join("");
}

export const seedHashOf = (seed: Hex): Hex => keccak256(seed);

/**
 * What starting a challenge game should do, given the wallet's on-chain session (null when there is
 * none or it can't be read):
 *  - "start": no live session, so commit the challenge seed;
 *  - "resume": a live session already uses the challenge seed, so carry on with it;
 *  - "busy": a live session uses another seed; that game must be finished (or expire) first.
 */
export function challengeStartDecision(
  session: { active: boolean; startTime: bigint; seedHash: Hex } | null | undefined,
  challengeSeed: Hex,
  nowMs: number = Date.now(),
): "start" | "resume" | "busy" {
  if (!session?.active) return "start";
  if (nowMs > Number(session.startTime) * 1000 + SESSION_TIMEOUT_MS) return "start";
  return session.seedHash.toLowerCase() === seedHashOf(challengeSeed).toLowerCase() ? "resume" : "busy";
}

/** A short "won by 860" / "lost by 2,100" / "tie" line for a finished challenge, from one side. */
export function marginText(c: ChallengeRecord, side: "challenger" | "opponent"): string | null {
  if (!c.result) return null;
  const mine = side === "challenger" ? c.score : c.result.score;
  const theirs = side === "challenger" ? c.result.score : c.score;
  if (mine === theirs) return "Tie";
  return `${mine > theirs ? "Won" : "Lost"} by ${Math.abs(mine - theirs).toLocaleString("en-US")}`;
}

/** "47 h left" / "35 min left" / "Expired", for the countdown. */
export function timeLeftText(expiresAt: number, now: number = Date.now()): string {
  const ms = expiresAt - now;
  if (ms <= 0) return "Expired";
  const mins = Math.ceil(ms / 60_000);
  if (mins < 60) return `${mins} min left`;
  return `${Math.floor(mins / 60)} h left`;
}

/** The public shape of a record (what the API returns). Everything in it is already public on Celo. */
export const publicChallenge = (c: ChallengeRecord) => ({ ...c, status: challengeStatus(c) });
export type PublicChallenge = ReturnType<typeof publicChallenge>;

/** Validates a stored record read back from Redis; anything else is treated as missing. */
export function parseRecord(raw: string | null): ChallengeRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as ChallengeRecord;
    if (r?.v !== 1 || !ID_RE.test(r.id) || !ADDRESS_RE.test(r.challenger) || !BYTES32_RE.test(r.seed)) return null;
    if (!Number.isFinite(r.score) || !Number.isFinite(r.createdAt) || !Number.isFinite(r.expiresAt)) return null;
    return r;
  } catch {
    return null;
  }
}

// ── client: reporting results reliably ──────────────────────────────────────────

/** A challenge result the device still has to report: kept per wallet until the server has it. */
export interface PendingResult { id: string; txHash: Hash; at: number }
/** How long a device keeps trying to report a result. */
export const PENDING_MAX_AGE_MS = 72 * 60 * 60 * 1000;

/** Adds a result to report (once per transaction) and drops any too old to matter. */
export function addPending(list: PendingResult[], item: PendingResult, now: number = Date.now()): PendingResult[] {
  const kept = prunePending(list, now).filter((p) => p.txHash.toLowerCase() !== item.txHash.toLowerCase() || p.id !== item.id);
  return [...kept, item];
}

export function prunePending(list: PendingResult[], now: number = Date.now()): PendingResult[] {
  return list.filter((p) => now - p.at <= PENDING_MAX_AGE_MS);
}

export function parsePending(raw: string | null): PendingResult[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v)
      ? v.filter((p): p is PendingResult => !!p && ID_RE.test(p.id) && BYTES32_RE.test(p.txHash) && Number.isFinite(p.at))
      : [];
  } catch {
    return [];
  }
}

/**
 * Whether a reply means "try again later" (the server or Celo is behind) rather than a final answer.
 * A network failure (no reply) is retried too.
 */
export function isRetryable(status: number | null, code: string | null | undefined): boolean {
  if (status === null) return true;
  if (status >= 500) return true;
  // The per-minute limit on accept and result (not the daily creation limit, which is "rate_limited").
  if (status === 429) return code === "slow_down";
  return status === 409 && (code === "game_pending" || code === "busy" || code === "no_session");
}
