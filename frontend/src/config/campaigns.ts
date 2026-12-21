/**
 * Campaign settings: times, pools and the feedback questions. Change them here, not in code.
 *
 * Times are ISO instants (UTC). `startsAt` is 2:00 PM WAT on Wednesday 23 Dec 2026 (13:00 UTC).
 * The end dates are placeholders until the team confirms them.
 */
export interface FeedbackQuestion {
  /** Stable key stored with each answer. Never reuse or rename a shipped id. */
  id: string;
  label: string;
  /** Longest answer allowed, in characters. */
  maxLength: number;
  required: boolean;
}

export interface FeedbackCampaign {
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
  startsAt: "2026-12-23T13:00:00.000Z",
  endsAt: "2027-01-06T22:59:00.000Z",
  poolG: 5000,
  firstCount: 10,
  firstRewardG: 200,
  rewardG: 100,
  questions: [
    { id: "q1", label: "What do you enjoy most about BlockSlide?", maxLength: 500, required: true },
    { id: "q2", label: "What is the first thing you would change?", maxLength: 500, required: true },
    { id: "q3", label: "Anything else we should know? (optional)", maxLength: 500, required: false },
  ],
};
