/**
 * Admin-only preview of the feedback form, before the round opens. Shown on the admin's own profile
 * at /profile/<wallet>?previewFeedback=1. Nothing is sent and nothing is stored; other visitors see
 * no change.
 */
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";
import { isAdminWallet } from "../config/admins";
import { maxPeople } from "./feedbackBounty";
import type { FeedbackStatus } from "../hooks/useFeedback";

export function feedbackPreviewRequested(search: string, viewer: string | null | undefined): boolean {
  return isAdminWallet(viewer) && new URLSearchParams(search).get("previewFeedback") === "1";
}

/** "Preview: opens Wed 2:00 PM WAT", from the campaign start time, in West Africa Time. */
export function previewOpensCopy(startsAt: string): string {
  const when = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "Africa/Lagos" })
    .format(new Date(startsAt))
    .replace(",", "");
  return `Preview: opens ${when} WAT`;
}

/** The status the preview shows: the campaign's questions and pool, with nothing from the server. */
export function previewStatus(): FeedbackStatus {
  const c = FEEDBACK_CAMPAIGN;
  return {
    open: false,
    startsAt: c.startsAt,
    endsAt: c.endsAt,
    poolG: c.poolG,
    questions: c.questions,
    count: 0,
    rewardsLeft: maxPeople(c),
    nextRewardG: c.firstRewardG,
    submitted: false,
    mine: null,
  };
}
