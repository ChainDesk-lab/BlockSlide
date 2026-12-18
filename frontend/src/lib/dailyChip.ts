// The play-screen daily progress chip: which of its three looks to show, from the same claim view as the profile card.
import { claimView, type ClaimViewInput } from "./rewardsV8";

export type DailyChipState =
  | { kind: "hidden" }
  /** "3/7 today" with the 7-segment bar. */
  | { kind: "progress"; done: number; of: number }
  /** A reward is waiting: "Claim 25 G$", tapping opens the profile's Daily Rewards card. */
  | { kind: "claim"; amountG: number; label: string }
  /** The daily cap is used up: the bar is full and it says so. */
  | { kind: "done"; of: number };

export function dailyChipState(i: ClaimViewInput): DailyChipState {
  const view = claimView(i);
  switch (view.kind) {
    case "unverified":
      return { kind: "hidden" };
    case "waiting":
      return { kind: "claim", amountG: view.amountG, label: `Claim ${view.amountG} G$` };
    case "all":
      return { kind: "done", of: view.rewardsPerPlayer };
    case "claimed":
    case "nothing":
      return { kind: "progress", done: view.cycle.done, of: view.cycle.of };
  }
}

/** Where the claim chip goes: the profile's Daily Rewards card. */
export function dailyCardHref(address: string): string {
  return `/profile/${address}#daily-rewards`;
}
