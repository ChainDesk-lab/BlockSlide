import { OWNER_WALLETS } from "./admins";

/**
 * One prize place, paid in G$: either a dollar-equivalent amount (`usd`: the G$ quantity is set on payout
 * day, as in Bounties 1–4) or a fixed G$ amount (`g`, from Bounty 5). Exactly one of the two is set.
 */
export interface PrizePlace {
  place: number; // 1-based
  usd?: number;
  g?: number;
}

/**
 * Winner rules a bounty can opt into. Without rules, a bounty keeps the original behaviour (top
 * five by XP earned in the window). With rules, the API checks what it can on-chain and lists
 * the rest as checks the team makes before paying out (see lib/bountyEligibility).
 */
export interface BountyRules {
  /** Winners must pass GoodDollar's Identity.isWhitelisted, read on-chain. */
  goodDollarVerified?: boolean;
  /** Winners need at least this many successful Shop purchases inside the bounty window. */
  minPurchases?: number;
  /** Requirements the app can't check (for example an X follow); the team confirms them. */
  manualChecks?: string[];
}

/** An eligibility requirement and who checks it: the app (on-chain or leaderboard) or the team. */
export interface EligibilityItem {
  text: string;
  check: "on-chain" | "leaderboard" | "team" | "automatic";
}

/** A winner the team confirmed after every check: the wallet decides, the name is only shown. */
export interface ConfirmedWinner {
  place: number;
  address: `0x${string}`;
  username: string;
}

/**
 * Prize categories beyond the XP leaderboard (Bounty 5 on). Everything is counted from on-chain events
 * inside the window (lib/bountyActivity): ScoreSubmitted for play days, XpEarned for daily XP, and the
 * four Shop purchase events. Pools are dollar amounts paid in G$ and shared equally by the qualifiers.
 */
export interface BountyCategories {
  /** Shoppers: at least `minPurchases` paid Shop purchases inside the window share `poolG` G$ equally. */
  shoppers?: { minPurchases: number; poolG: number };
  /** Daily players: a completed game on `consecutiveDays` bounty days in a row share `poolG` G$ equally. */
  dailyPlayers?: { consecutiveDays: number; poolG: number };
  /** A daily XP leaderboard that resets at the start of each bounty day (recognition only, no prize). */
  dailyLeaderboard?: boolean;
  /**
   * Team-confirmed qualifiers of each pool, after every check and payout. When set on an ended bounty, the
   * lists show exactly these wallets as final (not scanned), each sharing the pool equally.
   */
  confirmed?: { shoppers?: ConfirmedWallet[]; dailyPlayers?: ConfirmedWallet[] };
}

/** A confirmed pool qualifier: the wallet decides, the name is only shown (blank when the player has none). */
export interface ConfirmedWallet {
  address: `0x${string}`;
  username: string;
}

export interface Bounty {
  id: string;
  title: string;
  description: string;
  startTime: string; // ISO UTC
  endTime: string;   // ISO UTC
  prizes: string;
  howToParticipate: string[];
  winnerCriteria: string;
  /** Optional per-place prizes, shown as a table. */
  prizeTable?: PrizePlace[];
  /** Optional eligibility requirements, shown as their own list with how each one is checked. */
  eligibility?: EligibilityItem[];
  rules?: BountyRules;
  /** Time zone the bounty is announced in, for display (times are stored in UTC). */
  timeZone?: { iana: string; label: string };
  /**
   * Exact window: the start is inclusive and the end exclusive, and both are resolved to exact
   * blocks (the first block at or after each time), so XP and purchases count only in blocks
   * timestamped at or after the start and before the end. Without it a bounty keeps the original
   * rule: the end instant is still live, and each boundary uses the block nearest in time.
   */
  exactWindow?: boolean;
  /**
   * Rule bounties, once the team has finished every check (on-chain and manual): the final
   * winners by place. When set on an ended bounty, the page shows exactly these players as the
   * final winners (not provisional), with their race XP from the standings, and skips the
   * on-chain purchase scan, so the result can't be held back by a slow or incomplete read.
   * Each winner is identified by `address`, its wallet (matched case-insensitively against the
   * standings). `username` is for display only: the page shows the name from the standings, and
   * falls back to this one if the wallet isn't in them. A username can change or be taken by
   * someone else; the wallet that was checked and paid can't.
   */
  confirmedWinners?: ConfirmedWinner[];
  /** Extra prize categories, counted from on-chain events (Bounty 5 on). */
  categories?: BountyCategories;
  /**
   * Bounty days, in hours from the start (24 = noon-to-noon days for a noon start). Day 1 starts at
   * startTime; the last day ends at endTime. Needed for daily players and the daily leaderboard.
   */
  dayHours?: number;
  /** Exclude the team's wallets (TEAM_WALLETS) from every list and prize. */
  excludeTeam?: boolean;
  /** Read GoodDollar verification at the bounty's end block for the final lists (live lists use the current state). */
  verifiedAtEnd?: boolean;
  /**
   * Block numbers for instants the bounty uses, keyed by ISO time: the first block at or after that instant
   * (the same value firstBlockAtOrAfter returns). Used instead of a search, so a cold request never waits on
   * the chain for them. The window start and end and each bounty-day start go here. Checked against chain
   * timestamps by the pins test (live with LIVE_CHAIN_CHECK=1).
   */
  pinnedBlocks?: Record<string, number>;
  /** Shown as the end of the window when the end is exclusive (e.g. 11:59 for a 12:00 exclusive end). */
  displayEndTime?: string;
}

/**
 * The team's wallets (lowercase), excluded from bounties with `excludeTeam`. They are the owner and admin
 * wallets of config/admins.ts, the prize wallet (the Safe) and the Safe's three signers.
 */
export const TEAM_WALLETS: readonly string[] = [...new Set([
  ...OWNER_WALLETS, // owner / admin wallets (config/admins.ts): 0x6816…e112 and 0xcb6f…1838
  "0x53c12c3f238f41a57282579ac659a1741375c773", // the Safe: owner of the game and prize wallet
  "0xa536044ef08e59846ecc4f94751364f66cc10c9a", // Safe signer
  "0x0c9a19a1a70cf2de67f8fab745c257d2f5fdbc18", // Safe signer
  "0x17e3d36ec33847c564d7b00fe616cf41309eb6f8", // Safe signer
])];
export const isTeamWallet = (address: string) => TEAM_WALLETS.includes(address.trim().toLowerCase());

// Bounty times: Aug 1 2026 12:00 PM WAT (UTC+1) = 2026-08-01T11:00:00Z
// Bounty times: Aug 3 2026 23:59:59 WAT (UTC+1) = 2026-08-03T22:59:59Z
// Bounty #2 times: Aug 7 2026 12:00 PM WAT (UTC+1) = 2026-08-07T11:00:00Z
// Bounty #2 times: Aug 14 2026 12:00 PM WAT (UTC+1) = 2026-08-14T11:00:00Z
// Bounty #3 times: Aug 17 2026 12:00 PM WAT (UTC+1) = 2026-08-17T11:00:00Z (Sunday) [STARTED TODAY]
// Bounty #3 times: Aug 25 2026 12:00 PM WAT (UTC+1) = 2026-08-25T11:00:00Z
//
// Scheduling: list bounties in start order, with ISO UTC times; they must not overlap.
// src/lib/bountySchedule.test.ts checks this list (scheduleProblems), so a bad entry fails CI.
// For a recurring run, spread recurringBounties({ idPrefix, firstStart, everyDays, durationDays,
// count, details }) from src/lib/bountySchedule.ts into this array. It only computes dates; the
// prize text and rules in `details` must be the team's approved values.
export const bounties: Bounty[] = [
  {
    id: "bounty-1",
    title: "BlockSlide Launch Bounty",
    description: "Join the BlockSlide launch celebration! Compete with verified players worldwide to earn top rankings and prizes.",
    startTime: "2026-08-01T11:00:00Z",
    endTime: "2026-08-03T22:59:59Z",
    prizes: "$30 prize pool",
    howToParticipate: [
      "Follow BlockSlide on X (@BlockSlideGame)",
      "Join our Telegram community for updates and tips",
      "Sign up on blockslide.app via email or wallet",
      "Verify your identity with GoodDollar (one-face-one-wallet)",
      "Play games during the bounty period",
      "Use shop boosts to climb faster on the leaderboard",
    ],
    winnerCriteria: "Top 5 verified players by XP earned during the bounty period",
  },
  {
    id: "bounty-2",
    title: "BlockSlide Week 2 Bounty",
    description: "Keep the momentum going! Compete in our second bounty week with verified players worldwide to earn top rankings and prizes.",
    startTime: "2026-08-07T11:00:00Z",
    endTime: "2026-08-14T11:00:00Z",
    prizes: "$20 prize pool",
    howToParticipate: [
      "Follow BlockSlide on X (@BlockSlideGame)",
      "Join our Telegram community for updates and tips",
      "Sign up on blockslide.app via email or wallet",
      "Verify your identity with GoodDollar (one-face-one-wallet)",
      "Play games during the bounty period",
      "Use shop boosts to climb faster on the leaderboard",
    ],
    winnerCriteria: "Top 5 verified players by XP earned during the bounty period",
  },
  {
    id: "bounty-3",
    title: "BlockSlide Week 3 Bounty",
    description: "The competition continues! Join our third bounty week to prove your skills and compete for prizes with verified players worldwide.",
    startTime: "2026-08-17T11:00:00Z",
    endTime: "2026-08-25T11:00:00Z",
    prizes: "$25 prize pool",
    howToParticipate: [
      "Follow BlockSlide on X (@BlockSlideGame)",
      "Join our Telegram community for updates and tips",
      "Sign up on blockslide.app via email or wallet",
      "Verify your identity with GoodDollar (one-face-one-wallet)",
      "Play games during the bounty period",
      "Use shop boosts to climb faster on the leaderboard",
    ],
    winnerCriteria: "Top 5 verified players by XP earned during the bounty period",
  },
  // Season 5 Leaderboard Race: 21 Nov 2026 1:00 PM WAT (UTC+1) = 2026-11-21T12:00:00Z,
  // to 26 Nov 2026 1:00 PM WAT = 2026-11-26T12:00:00Z (5 days). Fresh standings: XP earned
  // inside the window only; the main leaderboard keeps every player's full XP as before.
  {
    id: "bounty-4",
    title: "Season 5 Leaderboard Race",
    description: "Five days, a fresh leaderboard: everyone starts the race at 0 XP. The XP you earn during the race counts here and on the main leaderboard, exactly as usual.",
    startTime: "2026-11-21T12:00:00Z",
    endTime: "2026-11-26T12:00:00Z",
    prizes: "$30 equivalent in G$",
    prizeTable: [
      { place: 1, usd: 10 },
      { place: 2, usd: 7 },
      { place: 3, usd: 5 },
      { place: 4, usd: 5 },
      { place: 5, usd: 3 },
    ],
    howToParticipate: [
      "Sign in on blockslide.app with email or a wallet",
      "Verify your identity with GoodDollar (one face, one wallet)",
      "Play during the race: all the XP you earn counts",
      "Make at least 10 Shop purchases during the race",
      "Follow @blockslide_app on X",
    ],
    eligibility: [
      { text: "Follow @blockslide_app on X", check: "team" },
      { text: "Be GoodDollar verified", check: "on-chain" },
      { text: "Complete at least 10 qualifying BlockSlide Shop purchases during the race", check: "on-chain" },
      { text: "Finish in the top five eligible players on the race leaderboard", check: "leaderboard" },
    ],
    rules: {
      goodDollarVerified: true,
      minPurchases: 10,
      manualChecks: ["Follows @blockslide_app on X"],
    },
    winnerCriteria: "The five highest-ranked eligible players by XP earned during the race",
    timeZone: { iana: "Africa/Lagos", label: "WAT" },
    // Confirmed by the team on 27 Nov 2026: the only three players who met every rule (GoodDollar
    // verified, 10+ paid Shop purchases inside the race window, X follow). Places 4 and 5 unfilled.
    // These are the wallets paid by Safe tx 0x04fb3c3d…f778c0 on 28 Nov 2026.
    confirmedWinners: [
      { place: 1, address: "0x00C8279d4B7289b386b60B516151aD54c0cb26C7", username: "1234" },
      { place: 2, address: "0xD8BC8BD910E2D0b260e34bD9cD0870a80e53D247", username: "Boloooo" },
      { place: 3, address: "0xF0CEe28C693E945129FdB2c32C90Ac567aA4F781", username: "xthehacker" },
    ],
    // Start inclusive (13:00:00 WAT counts), end exclusive (13:00:00 WAT on 26 Nov doesn't).
    exactWindow: true,
  },
  // Bounty 5: Thu 11 Dec 2026 12:00 WAT (UTC+1) = 2026-12-11T11:00:00Z, to Tue 16 Dec 2026 11:59:59 WAT:
  // the end is exclusive at 12:00 WAT = 2026-12-16T11:00:00Z (5 days). Bounty days run noon to noon WAT.
  // Prizes, categories, eligibility and title approved by the team on 10 Dec 2026: purchases count per paid
  // transaction, players can win in more than one category, the Safe's signers are team wallets. Prizes are
  // fixed G$ amounts (changed from USD on 10 Dec): 165,000 G$ Top 5 + 50,000 G$ Shoppers + 45,000 G$ Daily
  // players = 260,000 G$.
  {
    id: "bounty-5",
    title: "BlockSlide December Bounty",
    description: "Five days, three ways to win. Climb the bounty leaderboard, make 15 Shop purchases, or play on 4 days in a row. Everyone starts at 0: only what you do during the bounty counts.",
    startTime: "2026-12-11T11:00:00Z",
    endTime: "2026-12-16T11:00:00Z",
    displayEndTime: "2026-12-16T10:59:00Z",
    // First block at or after each instant (chain timestamps checked; see the pins test).
    pinnedBlocks: {
      "2026-12-11T11:00:00.000Z": 85086042,
      "2026-12-12T11:00:00.000Z": 85172442,
      "2026-12-13T11:00:00.000Z": 85258842,
      "2026-12-14T11:00:00.000Z": 85345242,
      "2026-12-15T11:00:00.000Z": 85431642,
      "2026-12-16T11:00:00.000Z": 85518042,
    },
    prizes: "260,000 G$",
    prizeTable: [
      { place: 1, g: 70_000 },
      { place: 2, g: 45_000 },
      { place: 3, g: 25_000 },
      { place: 4, g: 15_000 },
      { place: 5, g: 10_000 },
    ],
    categories: {
      shoppers: { minPurchases: 15, poolG: 50_000 },
      dailyPlayers: { consecutiveDays: 4, poolG: 45_000 },
      dailyLeaderboard: true,
      // Confirmed by the team from the Bounty 5 payout report: Shoppers 50,000 G$ to denji alone; Daily players
      // 9,000 G$ each to these five wallets.
      confirmed: {
        shoppers: [
          { address: "0x95739c851b97f0B3E501635746Ef407191B67fEC", username: "denji" },
        ],
        dailyPlayers: [
          { address: "0x95739c851b97f0B3E501635746Ef407191B67fEC", username: "denji" },
          { address: "0xF0CEe28C693E945129FdB2c32C90Ac567aA4F781", username: "xthehacker" },
          { address: "0x5D8e8307E8cF0119b78c540A004b3ac0273A9d6F", username: "" },
          { address: "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4", username: "000" },
          { address: "0x00C8279d4B7289b386b60B516151aD54c0cb26C7", username: "1234" },
        ],
      },
    },
    dayHours: 24,
    howToParticipate: [
      "Sign in on blockslide.app with email or a wallet",
      "Verify your identity with GoodDollar (one face, one wallet) before the bounty ends",
      "Play during the bounty: every XP you earn counts on the bounty leaderboard",
      "Make 15 or more Shop purchases during the bounty to join the Shoppers pool",
      "Finish at least one game on 4 bounty days in a row to join the Daily players pool",
    ],
    eligibility: [
      { text: "Be GoodDollar verified when the bounty ends", check: "on-chain" },
      { text: "Team and admin wallets can't win in any category", check: "automatic" },
      { text: "Top 5: the five highest eligible players by XP earned during the bounty", check: "leaderboard" },
      { text: "Shoppers: 15 or more paid Shop purchases during the bounty", check: "on-chain" },
      { text: "Daily players: a finished game on 4 bounty days in a row (noon to noon WAT)", check: "on-chain" },
    ],
    rules: {
      goodDollarVerified: true,
    },
    winnerCriteria: "Top 5 by XP earned during the bounty (70,000, 45,000, 25,000, 15,000 and 10,000 G$); Shoppers share 50,000 G$; Daily players share 45,000 G$",
    timeZone: { iana: "Africa/Lagos", label: "WAT" },
    exactWindow: true,
    excludeTeam: true,
    verifiedAtEnd: true,
    // Final winners, confirmed by the team after every check and paid from the Safe by CSV Airdrop (260,000 G$):
    // the team's Bounty 5 payout report (11 Dec 11:00Z to 16 Dec 11:00Z, 10 non-team players). Shoppers
    // (denji, 50,000) and Daily players (all five, 9,000 each) are paid as listed in that report.
    confirmedWinners: [
      { place: 1, address: "0x95739c851b97f0B3E501635746Ef407191B67fEC", username: "denji" },
      { place: 2, address: "0xF0CEe28C693E945129FdB2c32C90Ac567aA4F781", username: "xthehacker" },
      { place: 3, address: "0x5D8e8307E8cF0119b78c540A004b3ac0273A9d6F", username: "" },
      { place: 4, address: "0x2287BB8c72A14955C86c107Dcbb3E8b8a33056f4", username: "000" },
      { place: 5, address: "0x00C8279d4B7289b386b60B516151aD54c0cb26C7", username: "1234" },
    ],
  },
  {
    // Bounty 6: same rules and window length as Bounty 5 (five days, noon WAT to noon WAT). Prize pool 300,000 G$
    // = Bounty 5's 260,000 G$ scaled by 300/260, rounded to whole thousands so the parts sum exactly.
    id: "bounty-6",
    title: "BlockSlide Holiday Bounty",
    description: "Five days, three ways to win. Climb the bounty leaderboard, make 15 Shop purchases, or play on 4 days in a row. Everyone starts at 0: only what you do during the bounty counts.",
    startTime: "2026-12-18T11:00:00Z",
    endTime: "2026-12-23T11:00:00Z",
    displayEndTime: "2026-12-23T10:59:00Z",
    prizes: "300,000 G$",
    prizeTable: [
      { place: 1, g: 80_000 },
      { place: 2, g: 52_000 },
      { place: 3, g: 29_000 },
      { place: 4, g: 17_000 },
      { place: 5, g: 12_000 },
    ],
    categories: {
      shoppers: { minPurchases: 15, poolG: 58_000 },
      dailyPlayers: { consecutiveDays: 4, poolG: 52_000 },
      dailyLeaderboard: true,
    },
    dayHours: 24,
    howToParticipate: [
      "Sign in on blockslide.app with email or a wallet",
      "Verify your identity with GoodDollar (one face, one wallet) before the bounty ends",
      "Play during the bounty: every XP you earn counts on the bounty leaderboard",
      "Make 15 or more Shop purchases during the bounty to join the Shoppers pool",
      "Finish at least one game on 4 bounty days in a row to join the Daily players pool",
    ],
    eligibility: [
      { text: "Be GoodDollar verified when the bounty ends", check: "on-chain" },
      { text: "Team and admin wallets can't win in any category", check: "automatic" },
      { text: "Top 5: the five highest eligible players by XP earned during the bounty", check: "leaderboard" },
      { text: "Shoppers: 15 or more paid Shop purchases during the bounty", check: "on-chain" },
      { text: "Daily players: a finished game on 4 bounty days in a row (noon to noon WAT)", check: "on-chain" },
    ],
    rules: {
      goodDollarVerified: true,
    },
    winnerCriteria: "Top 5 by XP earned during the bounty (80,000, 52,000, 29,000, 17,000 and 12,000 G$); Shoppers share 58,000 G$; Daily players share 52,000 G$",
    timeZone: { iana: "Africa/Lagos", label: "WAT" },
    exactWindow: true,
    excludeTeam: true,
    verifiedAtEnd: true,
  },
];

export function getBountyStatus(bounty: Bounty, now: Date = new Date()): "upcoming" | "live" | "ended" {
  const startTime = new Date(bounty.startTime);
  const endTime = new Date(bounty.endTime);

  if (now < startTime) return "upcoming";
  if (bounty.exactWindow ? now < endTime : now <= endTime) return "live";
  return "ended";
}
