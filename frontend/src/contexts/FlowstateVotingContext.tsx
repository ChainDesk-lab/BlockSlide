import { createContext, useContext, useEffect } from "react";
import { useToast } from "./ToastContext";
import { useFlowstateVoting } from "../hooks/useFlowstateVoting";

interface FlowstateVotingContextValue {
  triggerVotingReminder: () => boolean;
  /** The vote pop-up is on screen (lets the next pop-up wait its turn). */
  isOpen: boolean;
}

const FlowstateVotingContext = createContext<FlowstateVotingContextValue>({
  triggerVotingReminder: () => false,
  isOpen: false,
});

export function useFlowstateVotingContext() {
  return useContext(FlowstateVotingContext);
}

export function FlowstateVotingProvider({ children }: { children: React.ReactNode }) {
  const { shouldShow, triggerVotingReminder, dismissForWeek, close, voteUrl } = useFlowstateVoting();
  const { showToast } = useToast();

  // The vote is a non-modal toast now. Once it is queued, the hook is closed so it is not queued twice.
  useEffect(() => {
    if (!shouldShow) return;
    showToast(
      <>Support BlockSlide by voting on Flow States. Verified players can vote to help BlockSlide thrive.</>,
      "info",
      undefined,
      [
        { label: "Vote", onClick: () => window.open(voteUrl, "_blank", "noopener,noreferrer") },
        { label: "Not this week", onClick: () => dismissForWeek() },
      ],
    );
    close();
  }, [shouldShow, showToast, close, dismissForWeek, voteUrl]);

  return (
    <FlowstateVotingContext.Provider value={{ triggerVotingReminder, isOpen: shouldShow }}>
      {children}
    </FlowstateVotingContext.Provider>
  );
}
