import { describe, expect, it } from "vitest";
import { canMarkPaid, markPaidLabel, payGate, payoutLabel, selectionState, toggleAll } from "./adminModel";

const H = "0x" + "ab".repeat(32);

describe("Pay gate", () => {
  it("is off while the funding check runs, and when it failed", () => {
    expect(payGate({ step: "loading" }, false).enabled).toBe(false);
    expect(payGate({ step: "error" }, false).enabled).toBe(false);
  });
  it("is off while any wallet wasn't checked, and says how many", () => {
    const g = payGate({ step: "done", missing: 1, incomplete: 2 }, false);
    expect(g.enabled).toBe(false);
    expect(g.reason).toContain("3 wallets");
    expect(payGate({ step: "done", missing: 0, incomplete: 1 }, false).reason).toContain("1 wallet hasn't");
  });
  it("is on once the check is complete", () => {
    expect(payGate({ step: "done", missing: 0, incomplete: 0 }, false)).toEqual({ enabled: true, reason: null });
  });
  it("an override turns it on whatever the check says", () => {
    expect(payGate({ step: "loading" }, true).enabled).toBe(true);
    expect(payGate({ step: "error" }, true).enabled).toBe(true);
    expect(payGate({ step: "done", missing: 4, incomplete: 0 }, true).enabled).toBe(true);
  });
});

describe("payout selection", () => {
  const items = [
    { id: "a", status: "pending" as const },
    { id: "b", status: "paid" as const },
    { id: "c", status: "pending" as const },
  ];
  it("only unpaid rows can be selected", () => {
    expect(selectionState(items, new Set()).selectable).toEqual(["a", "c"]);
  });
  it("select all picks the unpaid rows, and a second press clears them", () => {
    const all = toggleAll(items, new Set());
    expect([...all].sort()).toEqual(["a", "c"]);
    expect(selectionState(items, all).allSelected).toBe(true);
    expect(toggleAll(items, all).size).toBe(0);
  });
  it("a partial selection is reported as partial", () => {
    const s = selectionState(items, new Set(["a"]));
    expect(s.someSelected).toBe(true);
    expect(s.allSelected).toBe(false);
  });
  it("with nothing unpaid there is nothing to select", () => {
    const paid = [{ id: "b", status: "paid" as const }];
    expect(selectionState(paid, new Set()).selectable).toEqual([]);
    expect(selectionState(paid, new Set()).allSelected).toBe(false);
  });
});

describe("mark-paid button", () => {
  it("reads 'Select payouts to mark paid' with nothing selected, never 'Mark 0 paid'", () => {
    expect(markPaidLabel(0)).toBe("Select payouts to mark paid");
    expect(markPaidLabel(3)).toBe("Mark 3 paid");
  });
  it("needs a selection and a valid transaction hash", () => {
    expect(canMarkPaid(0, H)).toBe(false);
    expect(canMarkPaid(2, "")).toBe(false);
    expect(canMarkPaid(2, H)).toBe(true);
    expect(canMarkPaid(2, "0x123")).toBe(false);
  });
});

describe("payout label", () => {
  it("shows the type once when the note only repeats it", () => {
    expect(payoutLabel({ kind: "campus", note: "Campus ambassador" })).toEqual({ type: "Campus ambassador", note: null });
    expect(payoutLabel({ kind: "campus", note: "campus AMBASSADOR " })).toEqual({ type: "Campus ambassador", note: null });
  });
  it("puts a different note on its own line", () => {
    expect(payoutLabel({ kind: "campus", note: "Lagos meetup" })).toEqual({ type: "Campus ambassador", note: "Lagos meetup" });
  });
  it("no note, no second line", () => {
    expect(payoutLabel({ kind: "feedback", note: undefined })).toEqual({ type: "Feedback bounty", note: null });
  });
});

import { feedbackSummary, unpaidSummary } from "./adminModel";

describe("summary numbers", () => {
  it("unpaid payouts: count and G$ of the pending ones only", () => {
    expect(unpaidSummary([
      { status: "pending", amountG: 100 }, { status: "paid", amountG: 999 }, { status: "pending", amountG: 50 },
    ])).toEqual({ count: 2, g: 150 });
    expect(unpaidSummary([])).toEqual({ count: 0, g: 0 });
  });
  it("feedback: all submissions, and the waiting ones", () => {
    expect(feedbackSummary([{ status: "pending" }, { status: "approved" }, { status: "pending" }])).toEqual({ submitted: 3, waiting: 2 });
  });
});
