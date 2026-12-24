/**
 * Client-side submit and claim failures, sent to /api/client-error so they can be read in Vercel logs.
 * Only the fields below are sent: no wallet address, no seed, no score data beyond the error itself.
 */

export const CLIENT_ERROR_STAGES = ["simulate", "sign", "send", "receipt", "check", "claim", "gate"] as const;
export const CLIENT_ERROR_WALLETS = ["magic", "wallet", "other"] as const;

export type ClientErrorReport = {
  code: string;
  stage: (typeof CLIENT_ERROR_STAGES)[number];
  errorName: string;
  revertReason: string | null;
  walletType: (typeof CLIENT_ERROR_WALLETS)[number];
  appVersion: string;
  /** Redacted raw error text from the player's own "Report problem" tap. Null for automatic reports. */
  detail?: string | null;
  /** True when the player pressed Report problem. */
  reported?: boolean;
};

const clip = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

/** Validates an untrusted report. Returns null if it doesn't have the expected shape. */
export function sanitizeClientError(input: unknown): ClientErrorReport | null {
  if (!input || typeof input !== "object") return null;
  const r = input as Record<string, unknown>;
  const stage = CLIENT_ERROR_STAGES.find((s) => s === r.stage);
  const walletType = CLIENT_ERROR_WALLETS.find((w) => w === r.walletType);
  const code = clip(r.code, 40);
  if (!stage || !walletType || !/^[A-Z]{3,4}-[A-Z0-9_]+$/.test(code)) return null;
  const base: ClientErrorReport = {
    code,
    stage,
    walletType,
    errorName: clip(r.errorName, 60) || "unknown",
    revertReason: clip(r.revertReason, 80) || null,
    appVersion: clip(r.appVersion, 40) || "unknown",
  };
  // Automatic reports keep the original shape. Only a player's Report problem adds detail.
  const detail = clip(r.detail, 160);
  if (detail) return { ...base, detail, reported: r.reported === true };
  return base;
}

/** Fire-and-forget. A failed report must never change what the player sees. */
export function reportClientError(report: ClientErrorReport): void {
  try {
    void fetch("/api/client-error", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(report),
      keepalive: true,
    }).catch(() => { /* offline: nothing to do */ });
  } catch { /* ignore */ }
}

export const APP_VERSION: string = process.env.NEXT_PUBLIC_APP_VERSION || "unknown";
