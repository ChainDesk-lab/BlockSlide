/**
 * Pure rules behind the admin screens (no React, no network). The panels call these so the
 * disabled states and the selection behaviour can be tested directly.
 */
import { KIND_LABEL, TX_HASH_RE, type CampaignPayout } from "./campaignPayouts";

/** The funding check of one pending request, as the Pay button sees it. */
export type FundingGate =
  | { step: "loading" }
  | { step: "error" }
  | { step: "done"; missing: number; incomplete: number };

export interface PayGate {
  enabled: boolean;
  /** Why Pay is off, for the line under the button. Null when it is on. */
  reason: string | null;
}

/**
 * Pay is off until the funding check has finished for every wallet. An admin can override that after
 * confirming it, which is the only way to pay while wallets are unchecked.
 */
export function payGate(check: FundingGate, overridden: boolean): PayGate {
  if (overridden) return { enabled: true, reason: null };
  if (check.step === "loading") return { enabled: false, reason: "Waiting for the funding check to finish." };
  if (check.step === "error") return { enabled: false, reason: "The funding check failed. Check again, or override it below." };
  const unchecked = check.missing + check.incomplete;
  if (unchecked > 0) {
    return {
      enabled: false,
      reason: `${unchecked} ${unchecked === 1 ? "wallet hasn't" : "wallets haven't"} been checked yet. Check again, or override it below.`,
    };
  }
  return { enabled: true, reason: null };
}

/** The selection state of the unpaid rows of a payout list. */
export interface Selection {
  /** Ids of the rows that can be selected: unpaid ones only. */
  selectable: string[];
  allSelected: boolean;
  someSelected: boolean;
}

export function selectionState(items: Array<Pick<CampaignPayout, "id" | "status">>, selected: ReadonlySet<string>): Selection {
  const selectable = items.filter((p) => p.status === "pending").map((p) => p.id);
  const picked = selectable.filter((id) => selected.has(id)).length;
  return {
    selectable,
    allSelected: selectable.length > 0 && picked === selectable.length,
    someSelected: picked > 0 && picked < selectable.length,
  };
}

/** Select all unpaid rows, or clear the selection if they are all selected already. */
export function toggleAll(items: Array<Pick<CampaignPayout, "id" | "status">>, selected: ReadonlySet<string>): Set<string> {
  const { selectable, allSelected } = selectionState(items, selected);
  return allSelected ? new Set() : new Set(selectable);
}

/** The mark-paid button's text: never "Mark 0 paid". */
export function markPaidLabel(selectedCount: number): string {
  return selectedCount === 0 ? "Select payouts to mark paid" : `Mark ${selectedCount} paid`;
}

/** Whether the mark-paid button can be used: something selected and a valid batch transaction hash. */
export function canMarkPaid(selectedCount: number, txHash: string): boolean {
  return selectedCount > 0 && TX_HASH_RE.test(txHash.trim());
}

/**
 * How a payout is labelled: the type once, and the note on a second line only when it says something
 * other than the type (a campus note that repeats "Campus ambassador" would otherwise show twice).
 */
export function payoutLabel(p: Pick<CampaignPayout, "kind" | "note">): { type: string; note: string | null } {
  const type = KIND_LABEL[p.kind];
  const note = p.note?.trim() ?? "";
  const repeats = note === "" || note.toLowerCase() === type.toLowerCase();
  return { type, note: repeats ? null : note };
}

/** Unpaid campaign and campus payouts: how many, and the G$ still to send. */
export function unpaidSummary(items: Array<Pick<CampaignPayout, "status" | "amountG">>): { count: number; g: number } {
  const open = items.filter((p) => p.status === "pending");
  return { count: open.length, g: open.reduce((n, p) => n + p.amountG, 0) };
}

/** Feedback submissions: all of them, and those waiting for a decision. */
export function feedbackSummary(rows: Array<{ status: string }>): { submitted: number; waiting: number } {
  return { submitted: rows.length, waiting: rows.filter((r) => r.status === "pending").length };
}
