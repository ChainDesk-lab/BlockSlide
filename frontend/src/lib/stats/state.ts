/**
 * The persisted aggregate and the pure functions that grow and read it.
 *
 * The state is designed so a refresh only ever scans blocks ABOVE the
 * checkpoint. Applying a log is therefore idempotent-by-construction: a block
 * is never visited twice, so counters cannot double-count.
 */
import {
  ADDRESS_TOPIC, BASE_WEEK, GENESIS_BLOCK, PLAYER_EVENT_NAMES,
  TOPIC_TO_EVENT, blockDay, blockToUnix, weekIndexOf, weekIndexToISO,
} from "./config";

export const STATE_VERSION = 1;

/** [firstBlock, lastBlock, eventCount, gamesCompleted, eventMask, weekBitmapHex] */
export type AddrRow = [number, number, number, number, number, string];

export interface StatsState {
  version: number;
  genesisBlock: number;
  /** Last block scanned, inclusive. */
  checkpointBlock: number;
  updatedAt: string;
  totalLogs: number;
  eventCounts: Record<string, number>;
  addrs: Record<string, AddrRow>;
  /** YYYY-MM-DD (UTC) -> event count */
  dailyEvents: Record<string, number>;
  /** Total G$ paid to players, in wei, as a decimal string (JSON has no BigInt). */
  rewardPaidWei: string;
  /**
   * Optional per-day detail, added after launch. An aggregate saved before it
   * existed simply lacks these fields; they fill in from `detailSinceBlock`
   * onward, so days before that block are unknown, not zero.
   */
  detailSinceBlock?: number;
  /** YYYY-MM-DD (UTC) -> sessions started, games completed, distinct active wallets */
  dailyDetail?: Record<string, DayDetail>;
  /** Newest last, capped at RECENT_EVENTS_MAX. Same coverage as dailyDetail. */
  recentEvents?: RecentEvent[];
  /**
   * Optional per-wallet XP inside a configured rewards season window, from
   * XpEarned. Raw and unreviewed: it feeds the "estimate" shown to players,
   * never a payout. Reset whenever the configured window changes; complete
   * only if `sinceBlock <= startBlock`.
   */
  seasonTally?: SeasonTally;
  /**
   * Optional per-wallet game starts, for the referral rules (lib/referrals.ts). Added after
   * launch; rebuilt from `checkpointBlock + 1` whenever it is missing or out of step, and filled
   * back to REFERRALS_START_BLOCK by scan.ts backfillSessionLog.
   */
  sessions?: SessionLog;
}

/**
 * Each wallet's latest game starts: its latest SESSION_DAYS_KEPT UTC days with a SessionStarted,
 * and on each of those days its latest SESSIONS_PER_DAY_KEPT starts (so at most 9 blocks a wallet).
 *
 * That is exactly enough to decide "at least 3 games on at least 2 different days, all at or after
 * time T" for any T in the past: the games at or after T are the wallet's most recent ones, so if
 * they meet the bar, the kept ones do too, and if the kept ones don't, nothing older could help.
 * Keeping the top of a set this way doesn't depend on the order blocks arrive in, which lets the
 * backfill add older history after newer blocks were already applied.
 */
export interface SessionLog {
  /** Every SessionStarted from this block through `throughBlock` is reflected in `wallets`. */
  coveredFrom: number;
  /** The last block applied. Equals checkpointBlock while the log is in step with the aggregate. */
  throughBlock: number;
  /** lowercase wallet -> its kept SessionStarted blocks, ascending */
  wallets: Record<string, number[]>;
}

export const SESSION_DAYS_KEPT = 3;
export const SESSIONS_PER_DAY_KEPT = 3;

/** `blocks` plus `block`, trimmed to the latest SESSION_DAYS_KEPT days and SESSIONS_PER_DAY_KEPT per day. */
export function addSession(blocks: number[] | undefined, block: number): number[] {
  const byDay = new Map<string, number[]>();
  for (const b of [...(blocks ?? []), block].sort((x, y) => x - y)) {
    const d = blockDay(b);
    const list = byDay.get(d);
    if (list) list.push(b); else byDay.set(d, [b]);
  }
  return [...byDay.keys()].sort().slice(-SESSION_DAYS_KEPT).flatMap((d) => (byDay.get(d) as number[]).slice(-SESSIONS_PER_DAY_KEPT));
}

const isSessionLog = (v: unknown): v is SessionLog => {
  const s = v as SessionLog | undefined;
  return !!s && Number.isInteger(s.coveredFrom) && Number.isInteger(s.throughBlock)
    && typeof s.wallets === "object" && s.wallets !== null && !Array.isArray(s.wallets);
};

/**
 * The session log, ready to extend from checkpointBlock. A missing, malformed or out-of-step log
 * (something advanced the checkpoint without updating it, e.g. a reseed or an older build) is
 * started again from checkpointBlock + 1; the backfill then refills the history it lost.
 */
export function ensureSessionLog(state: StatsState): SessionLog {
  if (!isSessionLog(state.sessions) || state.sessions.throughBlock !== state.checkpointBlock) {
    state.sessions = { coveredFrom: state.checkpointBlock + 1, throughBlock: state.checkpointBlock, wallets: {} };
  }
  return state.sessions;
}

const sessionWallet = (log: RawLog): string | null => {
  if (TOPIC_TO_EVENT[log.topics?.[0] ?? ""]?.name !== "SessionStarted") return null;
  const t1 = log.topics?.[1];
  return t1 && ADDRESS_TOPIC.test(t1) ? ("0x" + t1.slice(26)).toLowerCase() : null;
};

/**
 * Folds older game starts into the session log: `logs` are the game contract's logs for blocks
 * [fromBlock, coveredFrom - 1], read after everything above them was applied. Anything outside
 * that range is ignored, so no block is ever counted twice.
 */
export function backfillSessions(state: StatsState, logs: RawLog[], fromBlock: number): SessionLog {
  const s = ensureSessionLog(state);
  if (fromBlock >= s.coveredFrom) return s;
  for (const log of logs) {
    if (log.blockNumber < fromBlock || log.blockNumber >= s.coveredFrom) continue;
    const addr = sessionWallet(log);
    if (addr) s.wallets[addr] = addSession(s.wallets[addr], log.blockNumber);
  }
  s.coveredFrom = fromBlock;
  return s;
}

export interface SeasonWindow { startBlock: number; endBlock: number | null }

export interface SeasonTally {
  key: string;
  startBlock: number;
  endBlock: number | null;
  /** First block this tally observed. */
  sinceBlock: number;
  /** lowercase wallet -> XP (decimal string) */
  xp: Record<string, string>;
}

const windowKey = (w: SeasonWindow) => `${w.startBlock}:${w.endBlock ?? ""}`;

/** A wallet's raw season XP from the tally, and whether the tally covers the whole window. */
export function seasonXpOf(state: StatsState, window: SeasonWindow, wallet: string): { xp: bigint; complete: boolean } | null {
  const t = state.seasonTally;
  if (!t || t.key !== windowKey(window)) return null;
  return { xp: BigInt(t.xp[wallet.toLowerCase()] ?? "0"), complete: t.sinceBlock <= t.startBlock };
}

export interface DayDetail { sessions: number; games: number; active: number }

export type RecentEventType =
  | "SessionStarted" | "ScoreSubmitted" | "RewardPaid"
  | "ShieldPurchased" | "XpBoostPurchased" | "UndoPurchased" | "CosmeticPurchased";

export interface RecentEvent {
  block: number;
  tx: string | null;
  type: RecentEventType;
  player: string;
  /** ScoreSubmitted: score and highest tile. RewardPaid: milestone tile. */
  score?: number;
  tile?: number;
  /** RewardPaid: G$ amount in wei, as a decimal string. */
  amountWei?: string;
}

export const RECENT_EVENTS_MAX = 30;
const RECENT_TYPES = new Set<string>([
  "SessionStarted", "ScoreSubmitted", "RewardPaid",
  "ShieldPurchased", "XpBoostPurchased", "UndoPurchased", "CosmeticPurchased",
]);

/** The Nth 32-byte word of ABI-encoded log data, or null if it isn't there. */
function dataWord(data: string | undefined, n: number): bigint | null {
  if (!data || data.length < 2 + 64 * (n + 1)) return null;
  return BigInt("0x" + data.slice(2 + 64 * n, 2 + 64 * (n + 1)));
}

const dayOf = (block: number) => new Date(blockToUnix(block) * 1000).toISOString().slice(0, 10);

export function emptyState(): StatsState {
  return {
    version: STATE_VERSION,
    genesisBlock: GENESIS_BLOCK,
    checkpointBlock: GENESIS_BLOCK - 1,
    updatedAt: new Date(0).toISOString(),
    totalLogs: 0,
    eventCounts: {},
    addrs: {},
    dailyEvents: {},
    rewardPaidWei: "0",
  };
}

function setBit(hex: string, bit: number): string {
  if (bit < 0) return hex;
  const next = (BigInt("0x" + (hex || "0")) | (1n << BigInt(bit))).toString(16);
  return next;
}
function hasBit(hex: string, bit: number): boolean {
  if (bit < 0) return false;
  return ((BigInt("0x" + (hex || "0")) >> BigInt(bit)) & 1n) === 1n;
}

export interface RawLog { blockNumber: number; topics: string[]; data?: string; transactionHash?: string }

/**
 * Fold new logs into the state. Caller guarantees every log sits above
 * state.checkpointBlock; it then advances the checkpoint.
 */
export function applyLogs(state: StatsState, logs: RawLog[], newCheckpoint: number, season: SeasonWindow | null = null): StatsState {
  // Detail tracking starts at the first block this code ever scans.
  if (state.detailSinceBlock === undefined) state.detailSinceBlock = state.checkpointBlock + 1;
  if (season === null) {
    delete state.seasonTally;
  } else if (state.seasonTally?.key !== windowKey(season)) {
    state.seasonTally = {
      key: windowKey(season), startBlock: season.startBlock, endBlock: season.endBlock,
      sinceBlock: state.checkpointBlock + 1, xp: {},
    };
  }
  const tally = state.seasonTally;
  const detail = (state.dailyDetail ??= {});
  const recent = (state.recentEvents ??= []);
  const sessions = ensureSessionLog(state);

  for (const log of logs) {
    const meta = TOPIC_TO_EVENT[log.topics?.[0] ?? ""];
    state.totalLogs += 1;

    const unix = blockToUnix(log.blockNumber);
    const day = new Date(unix * 1000).toISOString().slice(0, 10);
    state.dailyEvents[day] = (state.dailyEvents[day] ?? 0) + 1;

    if (!meta) continue; // non-player event: counted in totalLogs, never as a wallet
    state.eventCounts[meta.name] = (state.eventCounts[meta.name] ?? 0) + 1;

    const t1 = log.topics?.[1];
    if (!t1 || !ADDRESS_TOPIC.test(t1)) continue;
    const addr = ("0x" + t1.slice(26)).toLowerCase();
    const week = weekIndexOf(unix) - BASE_WEEK;

    const d = (detail[day] ??= { sessions: 0, games: 0, active: 0 });
    if (meta.name === "SessionStarted") {
      d.sessions += 1;
      sessions.wallets[addr] = addSession(sessions.wallets[addr], log.blockNumber);
    }
    if (meta.name === "ScoreSubmitted") d.games += 1;
    // Logs arrive in block order, so a wallet is new to this day exactly when
    // its previous event fell on an earlier day (or it has none).
    const prev = state.addrs[addr];
    if (!prev || dayOf(prev[1]) !== day) d.active += 1;

    if (RECENT_TYPES.has(meta.name)) {
      const ev: RecentEvent = {
        block: log.blockNumber,
        tx: log.transactionHash ?? null,
        type: meta.name as RecentEventType,
        player: addr,
      };
      if (meta.name === "ScoreSubmitted") {
        // data words: [0] score, [1] highestTile
        const score = dataWord(log.data, 0), tile = dataWord(log.data, 1);
        if (score !== null) ev.score = Number(score);
        if (tile !== null) ev.tile = Number(tile);
      } else if (meta.name === "RewardPaid") {
        // data words: [0] milestone, [1] amount
        const milestone = dataWord(log.data, 0), amount = dataWord(log.data, 1);
        if (milestone !== null) ev.tile = Number(milestone);
        if (amount !== null) ev.amountWei = amount.toString();
      }
      recent.push(ev);
      if (recent.length > RECENT_EVENTS_MAX) recent.splice(0, recent.length - RECENT_EVENTS_MAX);
    }

    if (
      tally && meta.name === "XpEarned" && log.blockNumber >= tally.startBlock &&
      (tally.endBlock === null || log.blockNumber <= tally.endBlock)
    ) {
      // data words: [0] amount, [1] total
      const amount = dataWord(log.data, 0);
      if (amount !== null) tally.xp[addr] = (BigInt(tally.xp[addr] ?? "0") + amount).toString();
    }

    if (meta.name === "RewardPaid" && log.data && log.data.length >= 2 + 128) {
      // data words: [0] milestone, [1] amount
      const amount = BigInt("0x" + log.data.slice(2 + 64, 2 + 128));
      state.rewardPaidWei = (BigInt(state.rewardPaidWei || "0") + amount).toString();
    }

    const isGame = meta.name === "ScoreSubmitted";
    const row = state.addrs[addr];
    if (!row) {
      state.addrs[addr] = [log.blockNumber, log.blockNumber, 1, isGame ? 1 : 0, 1 << meta.bit, setBit("0", week)];
    } else {
      if (log.blockNumber < row[0]) row[0] = log.blockNumber;
      if (log.blockNumber > row[1]) row[1] = log.blockNumber;
      row[2] += 1;
      if (isGame) row[3] += 1;
      row[4] |= 1 << meta.bit;
      row[5] = setBit(row[5], week);
    }
  }
  state.checkpointBlock = newCheckpoint;
  sessions.throughBlock = newCheckpoint;
  state.updatedAt = new Date().toISOString();
  return state;
}

export interface WeekPoint { week: string; newWallets: number; activeWallets: number; events: number; cumulative: number; perWallet: number }
export interface FunnelStage { label: string; count: number; share: number }

export interface StatsSnapshot {
  updatedAt: string;
  checkpointBlock: number;
  genesisBlock: number;
  firstBlockTime: string;
  spanDays: number;
  playerWallets: number;
  totals: { logs: number; sessionsStarted: number; gamesCompleted: number; usernamesSet: number; rewardsPaid: number };
  funnel: FunnelStage[];
  weekly: WeekPoint[];
  daily: Array<{ day: string; events: number }>;
  recent: { events24h: number; events7d: number; events30d: number; active7d: number; active30d: number; new7d: number; new30d: number };
  retention: { oneEventOnly: number; multiWeek: number; span7d: number; span30d: number };
  engagement: Array<{ bucket: string; wallets: number }>;
  medianGames: number;
  totalGames: number;
  gDollarPaid: number;
  /**
   * Per-day sessions, games and active wallets, known only from `sinceDay`
   * (null when this aggregate has no detail yet). Windowed totals are null
   * when the window reaches back before coverage began.
   */
  detail: {
    sinceBlock: number | null;
    sinceDay: string | null;
    days: Array<{ day: string } & DayDetail>;
    window: Record<"7d" | "30d", { sessions: number; games: number } | null>;
  };
  /** Newest first. */
  recentEvents: RecentEvent[];
  /** Purchase counts from the shop's own events (legacy and V6 shapes). */
  shop: { shields: number; boosts: number; undoCredits: number; cosmetics: number };
}

const distinctFor = (state: StatsState, name: string): number => {
  const bit = PLAYER_EVENT_NAMES.indexOf(name);
  if (bit < 0) return 0;
  let n = 0;
  for (const row of Object.values(state.addrs)) if (row[4] & (1 << bit)) n += 1;
  return n;
};

export function derive(state: StatsState): StatsSnapshot {
  const rows = Object.values(state.addrs);
  const playerWallets = rows.length;

  const usernames = distinctFor(state, "UsernameSet");
  const sessions = distinctFor(state, "SessionStarted");
  const games = distinctFor(state, "ScoreSubmitted");
  const rewarded = distinctFor(state, "RewardPaid");

  const share = (n: number) => (playerWallets ? n / playerWallets : 0);
  const funnel: FunnelStage[] = [
    { label: "Player wallets", count: playerWallets, share: 1 },
    { label: "Set a username", count: usernames, share: share(usernames) },
    { label: "Started a session", count: sessions, share: share(sessions) },
    { label: "Completed a game", count: games, share: share(games) },
    { label: "Earned a G$ reward", count: rewarded, share: share(rewarded) },
  ];

  // Weekly series. Week bits are relative to the genesis week.
  const maxWeek = rows.reduce((m, r) => {
    const hex = BigInt("0x" + (r[5] || "0"));
    return Math.max(m, hex === 0n ? 0 : hex.toString(2).length - 1);
  }, 0);
  const newByWeek = new Array(maxWeek + 1).fill(0);
  const activeByWeek = new Array(maxWeek + 1).fill(0);
  for (const r of rows) {
    const fw = weekIndexOf(blockToUnix(r[0])) - BASE_WEEK;
    if (fw >= 0 && fw <= maxWeek) newByWeek[fw] += 1;
    for (let w = 0; w <= maxWeek; w++) if (hasBit(r[5], w)) activeByWeek[w] += 1;
  }
  const eventsByWeek = new Array(maxWeek + 1).fill(0);
  for (const [day, n] of Object.entries(state.dailyEvents)) {
    const w = weekIndexOf(Date.parse(day + "T00:00:00Z") / 1000) - BASE_WEEK;
    if (w >= 0 && w <= maxWeek) eventsByWeek[w] += n;
  }
  let cumulative = 0;
  const weekly: WeekPoint[] = [];
  for (let w = 0; w <= maxWeek; w++) {
    cumulative += newByWeek[w];
    weekly.push({
      week: weekIndexToISO(BASE_WEEK + w),
      newWallets: newByWeek[w],
      activeWallets: activeByWeek[w],
      events: eventsByWeek[w],
      cumulative,
      perWallet: activeByWeek[w] ? +(eventsByWeek[w] / activeByWeek[w]).toFixed(1) : 0,
    });
  }

  // The genesis week can precede the first player event (the contract was
  // deployed mid-week), which would render as an empty leading bar.
  while (weekly.length > 1 && weekly[0].newWallets === 0 && weekly[0].activeWallets === 0 && weekly[0].events === 0) {
    weekly.shift();
  }

  const daily = Object.entries(state.dailyEvents)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, events]) => ({ day, events }));

  const head = state.checkpointBlock;
  const since = (days: number) => head - days * 86_400;
  const sumDays = (days: number) => {
    const cutoff = new Date((blockToUnix(head) - days * 86_400) * 1000).toISOString().slice(0, 10);
    return daily.filter((d) => d.day >= cutoff).reduce((s, d) => s + d.events, 0);
  };
  const recent = {
    events24h: sumDays(1),
    events7d: sumDays(7),
    events30d: sumDays(30),
    active7d: rows.filter((r) => r[1] >= since(7)).length,
    active30d: rows.filter((r) => r[1] >= since(30)).length,
    new7d: rows.filter((r) => r[0] >= since(7)).length,
    new30d: rows.filter((r) => r[0] >= since(30)).length,
  };

  const retention = {
    oneEventOnly: rows.filter((r) => r[2] === 1).length,
    multiWeek: rows.filter((r) => {
      const hex = BigInt("0x" + (r[5] || "0"));
      let bits = 0, v = hex;
      while (v > 0n) { bits += Number(v & 1n); v >>= 1n; }
      return bits > 1;
    }).length,
    span7d: rows.filter((r) => r[1] - r[0] > 7 * 86_400).length,
    span30d: rows.filter((r) => r[1] - r[0] > 30 * 86_400).length,
  };

  // Distribution over GAMES COMPLETED, across the wallets that finished at least
  // one. Wallets that never completed a game are excluded, not shown as a zero
  // bucket, so the bars describe players rather than registrations.
  const buckets = [
    { bucket: "1 game", test: (n: number) => n === 1 },
    { bucket: "2-5", test: (n: number) => n >= 2 && n <= 5 },
    { bucket: "6-20", test: (n: number) => n >= 6 && n <= 20 },
    { bucket: "21-100", test: (n: number) => n >= 21 && n <= 100 },
    { bucket: "100+", test: (n: number) => n > 100 },
  ];
  const engagement = buckets.map((b) => ({ bucket: b.bucket, wallets: rows.filter((r) => b.test(r[3])).length }));

  const played = rows.map((r) => r[3]).filter((n) => n > 0).sort((a, b) => a - b);
  const medianGames = played.length ? played[Math.floor(played.length / 2)] : 0;
  const totalGames = rows.reduce((s, r) => s + r[3], 0);

  const sinceBlock = state.detailSinceBlock ?? null;
  const sinceDay = sinceBlock !== null && state.dailyDetail ? dayOf(sinceBlock) : null;
  const detailDays = Object.entries(state.dailyDetail ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, d]) => ({ day, ...d }));
  const headDay = dayOf(head);
  const windowTotals = (days: number) => {
    // The window's first day must be fully covered: coverage starts at the
    // beginning of a day only if sinceDay is before the window's first day.
    const first = new Date((blockToUnix(head) - (days - 1) * 86_400) * 1000).toISOString().slice(0, 10);
    if (sinceDay === null || sinceDay >= first) return null;
    const inWin = detailDays.filter((d) => d.day >= first && d.day <= headDay);
    return { sessions: inWin.reduce((a, d) => a + d.sessions, 0), games: inWin.reduce((a, d) => a + d.games, 0) };
  };
  const ec = state.eventCounts;

  const firstUnix = blockToUnix(state.genesisBlock);
  return {
    updatedAt: state.updatedAt,
    checkpointBlock: state.checkpointBlock,
    genesisBlock: state.genesisBlock,
    firstBlockTime: new Date(firstUnix * 1000).toISOString(),
    spanDays: +((blockToUnix(head) - firstUnix) / 86_400).toFixed(1),
    playerWallets,
    totals: {
      logs: state.totalLogs,
      sessionsStarted: state.eventCounts.SessionStarted ?? 0,
      gamesCompleted: state.eventCounts.ScoreSubmitted ?? 0,
      usernamesSet: state.eventCounts.UsernameSet ?? 0,
      rewardsPaid: state.eventCounts.RewardPaid ?? 0,
    },
    funnel, weekly, daily, recent, retention, engagement, medianGames, totalGames,
    gDollarPaid: Number(BigInt(state.rewardPaidWei || "0") / 10n ** 16n) / 100,
    detail: { sinceBlock, sinceDay, days: detailDays, window: { "7d": windowTotals(7), "30d": windowTotals(30) } },
    recentEvents: [...(state.recentEvents ?? [])].reverse(),
    shop: {
      shields: ec.ShieldPurchased ?? 0,
      boosts: ec.XpBoostPurchased ?? 0,
      undoCredits: ec.UndoPurchased ?? 0,
      cosmetics: ec.CosmeticPurchased ?? 0,
    },
  };
}
