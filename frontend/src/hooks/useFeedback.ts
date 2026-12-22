import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSigner } from "./useSigner";
import { feedbackMessage } from "../lib/feedbackBounty";

import type { FeedbackQuestion } from "../config/campaigns";

export type FeedbackQuestionView = FeedbackQuestion;

export interface FeedbackStatus {
  open: boolean;
  startsAt: string;
  endsAt: string;
  poolG: number;
  questions: FeedbackQuestionView[];
  count: number | null;
  rewardsLeft: number | null;
  nextRewardG: number | null;
  /** Whether this wallet has already sent feedback; null when unknown or no wallet. */
  submitted: boolean | null;
  mine: { status: "pending" | "approved" | "paid" | "rejected"; place: number | null; rewardG: number; reason: string | null } | null;
}

export type SubmitState =
  | { status: "idle" }
  | { status: "sending" }
  | { status: "sent"; rewardG: number; poolFinished: boolean }
  | { status: "error"; message: string };

const STATUS_KEY = "feedback-status";

/** Campaign state for a wallet, and submit (the wallet signs the request, so the server knows who sent it). */
export function useFeedback(address: string | undefined): { status: FeedbackStatus | null; loading: boolean; submit: (answers: Record<string, unknown>) => Promise<SubmitState>; state: SubmitState } {
  const { signer } = useSigner();
  const queryClient = useQueryClient();
  const [state, setState] = useState<SubmitState>({ status: "idle" });
  const q = useQuery({
    queryKey: [STATUS_KEY, address?.toLowerCase() ?? ""],
    queryFn: async (): Promise<FeedbackStatus> => {
      const res = await fetch(`/api/feedback${address ? `?address=${address}` : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`feedback status ${res.status}`);
      return (await res.json()) as FeedbackStatus;
    },
    staleTime: 15_000,
  });

  const submit = useCallback(async (answers: Record<string, unknown>): Promise<SubmitState> => {
    if (!address || !signer?.account) {
      const s: SubmitState = { status: "error", message: "Your wallet isn't ready yet. Try again in a moment." };
      setState(s);
      return s;
    }
    setState({ status: "sending" });
    const issuedAt = new Date().toISOString();
    let signature: `0x${string}`;
    try {
      signature = await signer.signMessage({ account: signer.account, message: feedbackMessage(address, issuedAt) });
    } catch {
      const s: SubmitState = { status: "error", message: "The signature was cancelled." };
      setState(s);
      return s;
    }
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, issuedAt, signature, answers }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; rewardG?: number; poolFinished?: boolean; message?: string; error?: string };
      if (res.ok && body.ok) {
        const s: SubmitState = { status: "sent", rewardG: body.rewardG ?? 0, poolFinished: !!body.poolFinished };
        setState(s);
        void queryClient.invalidateQueries({ queryKey: [STATUS_KEY] });
        return s;
      }
      const s: SubmitState = { status: "error", message: body.message ?? "Couldn't send your feedback. Try again." };
      setState(s);
      return s;
    } catch {
      const s: SubmitState = { status: "error", message: "Couldn't reach BlockSlide. Check your connection and try again." };
      setState(s);
      return s;
    }
  }, [address, signer, queryClient]);

  return { status: q.data ?? null, loading: q.isLoading, submit, state };
}
