/**
 * How the feedback questions look: an icon per answer option, and the placeholder for text answers.
 * Presentation only. The questions, ids and rules live in src/config/campaigns.ts.
 */

export type FeedbackIconName =
  | "x" | "chain" | "coin" | "wallet" | "id" | "sparkle" | "flame" | "bolt" | "moon" | "trophy" | "grid"
  | "user" | "gift" | "refresh" | "cart" | "help" | "check" | "undo" | "shield" | "gamepad";

/** Icon for each option label (the exact text in the config). Every option must have one; a test checks it. */
export const OPTION_ICON: Record<string, FeedbackIconName> = {
  // q1: how did you hear about BlockSlide
  "Friend or referral link": "chain",
  "X (Twitter)": "x",
  "GoodDollar app or community": "coin",
  "MiniPay": "wallet",
  "Campus event or ambassador": "id",
  "Other": "sparkle",
  // q2: how often do you play
  "Every day": "flame",
  "A few times a week": "bolt",
  "About once a week": "moon",
  "I'm new / just started": "sparkle",
  // q3: what brings you back
  "Beating my high score": "trophy",
  "Earning G$ (daily rewards, bounties)": "coin",
  "The leaderboard": "grid",
  "Keeping my streak": "flame",
  "It's relaxing / fun to pass time": "moon",
  "Playing alongside friends": "user",
  "Pip and the celebrations": "sparkle",
  // q4: what would make you stop
  "Saving scores fails or is slow": "refresh",
  "Gas or wallet problems": "wallet",
  "Shop items are too expensive": "cart",
  "Rewards feel too small": "coin",
  "Gets repetitive or boring": "gamepad",
  "Hard to understand how things work": "help",
  "Nothing, I'm happy": "check",
  // q6: which feature you use most
  "Undo / Rewind": "undo",
  "Shop boosts and shields": "shield",
  "Leaderboard (Overall or Today)": "trophy",
  "Daily rewards": "gift",
  "My Journey / profile": "user",
  "Referrals": "chain",
};

/** Placeholder for the text questions, by question id. */
export const PLACEHOLDER: Record<string, string> = {
  q7: "e.g. more daily challenges, cheaper boosts, a new game mode...",
  q9: "Anything on your mind? Optional.",
};
