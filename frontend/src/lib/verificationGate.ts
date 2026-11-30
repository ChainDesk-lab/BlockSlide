/**
 * Verification gate: unverified players get a few free games, then must verify their face with
 * GoodDollar before starting another one.
 *
 * The gate counts games two ways and uses the higher count:
 * - the subgraph's Player.gamesStarted: sessions started on-chain, on any device. A deployment
 *   without that field only has gamesPlayed, which counts submitted games;
 * - this device's count of games started for the wallet while it was unverified (localStorage),
 *   which also sees games that are never submitted.
 * The app re-reads both just before starting a game, waiting at most ~3 s for the subgraph. A count
 * that can't be read is unknown, and an unknown count never blocks anyone.
 *
 * This is enforced in the app. The contract itself doesn't yet refuse sessions from unverified
 * players, so someone calling it directly could still play, but they'd still earn no G$.
 */
import { keccak256 } from "viem";
import type { IdentityStatus } from "../hooks/useIdentity";

const fromEnv = Number(process.env.NEXT_PUBLIC_FREE_UNVERIFIED_GAMES);
/** Free games an unverified player can start. Override with NEXT_PUBLIC_FREE_UNVERIFIED_GAMES. */
export const FREE_UNVERIFIED_GAMES = Number.isInteger(fromEnv) && fromEnv >= 0 ? fromEnv : 3;

export type GateState =
  | { kind: "verified" }                        // no limit
  | { kind: "checking" }                        // identity still loading: don't block yet
  | { kind: "free"; remaining: number }         // unverified, still has free games
  | { kind: "blocked"; pending: boolean };      // unverified and out of free games

export function verificationGate(input: {
  status: IdentityStatus;
  canSubmit: boolean;
  /** Games this wallet has started (see combinedGamesStarted), or null if unknown. */
  gamesStarted: number | null;
  free?: number;
}): GateState {
  const free = input.free ?? FREE_UNVERIFIED_GAMES;
  if (input.canSubmit) return { kind: "verified" };
  if (input.status === "loading" || input.status === "no-wallet") return { kind: "checking" };
  // Unknown count (subgraph down and nothing local): don't lock anyone out on our own failure.
  const used = input.gamesStarted ?? 0;
  if (used < free) return { kind: "free", remaining: free - used };
  return { kind: "blocked", pending: input.status === "pending" };
}

/**
 * The count the gate uses: the higher of the subgraph's and this device's. Unknown (null) only when
 * the subgraph's count is unknown and this device has counted nothing, so our own outage never
 * blocks anyone. Once the subgraph has gamesStarted it takes over, as it counts every device.
 */
export function combinedGamesStarted(subgraph: number | null, local: number): number | null {
  if (subgraph === null) return local > 0 ? local : null;
  return Math.max(subgraph, local);
}

// ── This device's count ───────────────────────────────────────────────────────
// Stored per lower-cased wallet address in localStorage. Every access is guarded: storage can be
// missing (a server render), blocked (private browsing) or full, and none of that may throw.

const localKey = (address: string) => `blockslide_games_started_${address.toLowerCase()}`;
/** Recent games remembered per wallet, to recognise a resumed session. Far more than the free games. */
const RECENT_GAMES = 20;

type LocalRecord = { n: number; recent: string[] };

function readLocal(address: string): LocalRecord {
  try {
    const raw = globalThis.localStorage?.getItem(localKey(address));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return { n: 0, recent: [] };
    const { n, recent } = parsed as Partial<LocalRecord>;
    return {
      n: Number.isInteger(n) && (n as number) > 0 ? (n as number) : 0,
      recent: Array.isArray(recent) ? recent.filter((r): r is string => typeof r === "string") : [],
    };
  } catch {
    return { n: 0, recent: [] };
  }
}

/** Games this device has started for this wallet while it was unverified: 0 if none, or if storage is unavailable. */
export function localGamesStarted(address: string | undefined): number {
  return address ? readLocal(address).n : 0;
}

/**
 * Counts a game started on this device for an unverified wallet. Pass the game's seed: resuming a
 * session that's already counted hands back the same seed, and isn't counted again. Never throws;
 * without storage nothing is counted, and the subgraph's count still applies.
 */
export function recordGameStarted(address: string | undefined, seed?: string): void {
  if (!address) return;
  try {
    const record = readLocal(address);
    if (seed) {
      // The seed's hash (what startSession commits on-chain), shortened: enough to tell games apart.
      const game = keccak256(seed as `0x${string}`).slice(0, 18);
      if (record.recent.includes(game)) return;
      record.recent = [...record.recent, game].slice(-RECENT_GAMES);
    }
    record.n += 1;
    globalThis.localStorage?.setItem(localKey(address), JSON.stringify(record));
  } catch {
    /* storage unavailable or full: nothing is counted, and the subgraph's count still applies */
  }
}
