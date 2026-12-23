/**
 * Campaign settings: times, pools and the feedback questions. Change them here, not in code.
 *
 * Times are ISO instants (UTC). `startsAt` is 2:00 PM WAT on Wednesday 23 Dec 2026 (13:00 UTC).
 * The end dates are placeholders until the team confirms them.
 */
/** Stored answer for each kind: text (trimmed), single (the option), multi (options joined with " | "), scale (the number). */
interface FeedbackQuestionBase {
  /** Stable key stored with each answer. Never reuse or rename a shipped id. */
  id: string;
  label: string;
  required: boolean;
}

export interface TextQuestion extends FeedbackQuestionBase {
  kind: "text";
  /** Shortest answer that counts, in characters. */
  minLength: number;
  /** Longest answer allowed, in characters. */
  maxLength: number;
}

export interface SingleQuestion extends FeedbackQuestionBase {
  kind: "single";
  /** Option labels, stored exactly as written. */
  options: string[];
}

export interface MultiQuestion extends FeedbackQuestionBase {
  kind: "multi";
  options: string[];
  /** The most options that can be picked. */
  max: number;
  /** An option that can't be picked together with any other: picking it clears the rest, and vice versa. */
  exclusive?: string;
}

export interface ScaleQuestion extends FeedbackQuestionBase {
  kind: "scale";
  min: number;
  max: number;
  lowLabel?: string;
  highLabel?: string;
}

export type FeedbackQuestion = TextQuestion | SingleQuestion | MultiQuestion | ScaleQuestion;

export interface FeedbackCampaign {
  /** Stable id for this round; keys the saved progress in the browser. */
  id: string;
  startsAt: string;
  endsAt: string;
  /** Total G$ for the campaign. */
  poolG: number;
  /** The first N submissions get `firstRewardG`; later ones get `rewardG` until the pool is used. */
  firstCount: number;
  firstRewardG: number;
  rewardG: number;
  questions: FeedbackQuestion[];
}

export const FEEDBACK_CAMPAIGN: FeedbackCampaign = {
  id: "feedback-2026-12",
  startsAt: "2026-12-23T13:00:00.000Z",
  endsAt: "2027-01-06T22:59:00.000Z",
  poolG: 5000,
  firstCount: 10,
  firstRewardG: 200,
  rewardG: 100,
  questions: [
    {
      id: "q1", kind: "single", required: true, label: "How did you first hear about BlockSlide?",
      options: ["Friend or referral link", "X (Twitter)", "GoodDollar app or community", "MiniPay", "Campus event or ambassador", "Other"],
    },
    {
      id: "q2", kind: "single", required: true, label: "How often do you play?",
      options: ["Every day", "A few times a week", "About once a week", "I'm new / just started"],
    },
    {
      id: "q3", kind: "multi", required: true, max: 3, label: "What brings you back to play? Pick up to 3.",
      options: [
        "Beating my high score", "Earning G$ (daily rewards, bounties)", "The leaderboard", "Keeping my streak",
        "It's relaxing / fun to pass time", "Playing alongside friends", "Pip and the celebrations",
      ],
    },
    {
      id: "q4", kind: "multi", required: true, max: 2, exclusive: "Nothing, I'm happy", label: "What almost made you stop playing, or would make you stop? Pick up to 2.",
      options: [
        "Saving scores fails or is slow", "Gas or wallet problems", "Shop items are too expensive", "Rewards feel too small",
        "Gets repetitive or boring", "Hard to understand how things work", "Nothing, I'm happy",
      ],
    },
    {
      id: "q5", kind: "scale", required: true, min: 1, max: 5, lowLabel: "Very hard", highLabel: "Very easy",
      label: "How easy was it to start your first game?",
    },
    {
      id: "q6", kind: "single", required: true, label: "Which feature do you use most?",
      options: ["Undo / Rewind", "Shop boosts and shields", "Leaderboard (Overall or Today)", "Daily rewards", "My Journey / profile", "Referrals"],
    },
    {
      id: "q7", kind: "text", required: true, minLength: 20, maxLength: 500,
      label: "If you could change or add one thing to BlockSlide, what would it be?",
    },
    {
      id: "q8", kind: "scale", required: true, min: 0, max: 10, lowLabel: "Not likely", highLabel: "Very likely",
      label: "How likely are you to recommend BlockSlide to a friend?",
    },
    { id: "q9", kind: "text", required: false, minLength: 20, maxLength: 500, label: "Anything else you want to tell us?" },
  ],
};

/** The X campaign: post a BlockSlide post on X and send the link and a screenshot. */
export interface XCampaign {
  startsAt: string;
  endsAt: string;
  /** G$ per approved entry, and the total for the campaign. The number of approvals is poolG / rewardG. */
  rewardG: number;
  poolG: number;
  /** Largest screenshot, in bytes (checked on the server). */
  maxBytes: number;
}

export const X_CAMPAIGN: XCampaign = {
  startsAt: "2026-12-23T13:00:00.000Z",
  endsAt: "2027-01-06T22:59:00.000Z",
  rewardG: 100,
  poolG: 5000,
  maxBytes: 2 * 1024 * 1024,
};
