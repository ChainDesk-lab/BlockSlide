import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSigner } from "./useSigner";
import { xMessage } from "../lib/xCampaign";

export type MyEntryStatus = "pending" | "approved" | "paid" | "rejected";
export interface XStatus {
  open: boolean;
  startsAt: string;
  endsAt: string;
  rewardG: number;
  slotsLeft: number | null;
  mine: { status: MyEntryStatus; postUrl: string; reason: string | null } | null;
}
export type XSubmitState = { status: "idle" } | { status: "sending" } | { status: "sent" } | { status: "error"; message: string };

const KEY = "xcampaign-status";

/** The campaign state for a wallet, and submit (the wallet signs, the post link and screenshot go in one request). */
export function useXCampaign(address: string | undefined): { status: XStatus | null; loading: boolean; submit: (postUrl: string, screenshot: File) => Promise<XSubmitState>; state: XSubmitState } {
  const { signer } = useSigner();
  const queryClient = useQueryClient();
  const [state, setState] = useState<XSubmitState>({ status: "idle" });
  const q = useQuery({
    queryKey: [KEY, address?.toLowerCase() ?? ""],
    queryFn: async (): Promise<XStatus> => {
      const res = await fetch(`/api/xcampaign${address ? `?address=${address}` : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`x campaign status ${res.status}`);
      return (await res.json()) as XStatus;
    },
    staleTime: 15_000,
  });

  const submit = useCallback(async (postUrl: string, screenshot: File): Promise<XSubmitState> => {
    const fail = (message: string): XSubmitState => { const s: XSubmitState = { status: "error", message }; setState(s); return s; };
    if (!address || !signer?.account) return fail("Your wallet isn't ready yet. Try again in a moment.");
    setState({ status: "sending" });
    const issuedAt = new Date().toISOString();
    let signature: `0x${string}`;
    try {
      signature = await signer.signMessage({ account: signer.account, message: xMessage(address, issuedAt) });
    } catch {
      return fail("The signature was cancelled.");
    }
    const form = new FormData();
    form.set("address", address);
    form.set("issuedAt", issuedAt);
    form.set("signature", signature);
    form.set("postUrl", postUrl);
    form.set("screenshot", screenshot);
    try {
      const res = await fetch("/api/xcampaign", { method: "POST", body: form });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (res.ok && body.ok) {
        const s: XSubmitState = { status: "sent" };
        setState(s);
        void queryClient.invalidateQueries({ queryKey: [KEY] });
        return s;
      }
      return fail(body.message ?? "Couldn't send your entry. Try again.");
    } catch {
      return fail("Couldn't reach BlockSlide. Check your connection and try again.");
    }
  }, [address, signer, queryClient]);

  return { status: q.data ?? null, loading: q.isLoading, submit, state };
}
