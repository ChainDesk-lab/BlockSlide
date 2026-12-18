import type { ClientErrorReport } from "./clientError";

/**
 * A run that can't be saved (expired, replaced, seed lost, no session), as a client error report with stage
 * "gate". Carries no wallet address: the report says how often runs expire, not who.
 */
export function gateReport(args: { key: string; walletType: "magic" | "wallet" | "other"; appVersion: string }): ClientErrorReport {
  return {
    code: `GAME-${args.key}`,
    stage: "gate",
    errorName: args.key,
    revertReason: null,
    walletType: args.walletType,
    appVersion: args.appVersion,
  };
}
