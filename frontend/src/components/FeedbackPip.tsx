"use client";

import { useState } from "react";
import Pip from "./Pip";
import Modal from "./Modal";
import { useFeedback } from "../hooks/useFeedback";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";
import { watDayKey } from "../lib/feedbackPopup";

const DISMISS_KEY = "blockslide:pip-feedback:dismissed";

interface FeedbackPipProps {
  /** Whether the popup queue lets it show now (after a finished game, with no other popup open). */
  show: boolean;
  address: string | undefined;
  verified: boolean;
}

/**
 * Pip's reminder after a finished game: once per WAT day, dismissible with "Later", and never again once this
 * wallet has sent feedback. Only shown while the campaign is open and the player can send.
 */
export default function FeedbackPip({ show, address, verified }: FeedbackPipProps) {
  const day = watDayKey(new Date());
  const [dismissed, setDismissed] = useState(() => {
    try { return typeof window !== "undefined" && window.localStorage.getItem(DISMISS_KEY) === day; } catch { return false; }
  });
  const { status } = useFeedback(address);
  const close = () => {
    try { window.localStorage.setItem(DISMISS_KEY, day); } catch { /* storage blocked: it may show again */ }
    setDismissed(true);
  };
  const eligible = show && !dismissed && !!address && verified && !!status?.open && status.submitted === false;
  const giveFeedback = () => {
    close();
    window.location.assign(`/profile/${address}#feedback`);
  };
  return (
    <Modal open={eligible} titleId="fb-pip-title" onRequestClose={close} className="fb-pip">
      <div className="fb-pip__card">
        <Pip mood="focus" size={72} />
        <div className="fb-pip__text">
          <h2 id="fb-pip-title" className="fb-pip__title">Tell us what you think. Earn up to {FEEDBACK_CAMPAIGN.firstRewardG} G$.</h2>
        </div>
        <div className="fb-pip__actions">
          <button type="button" className="btn btn--xs" onClick={close}>Later</button>
          <button type="button" className="btn btn--xs btn--primary" data-autofocus onClick={giveFeedback}>Give feedback</button>
        </div>
      </div>
    </Modal>
  );
}
