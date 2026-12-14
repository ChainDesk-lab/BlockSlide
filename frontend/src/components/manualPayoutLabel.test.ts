/** The "Manual one-off" label and approval note on /admin/payouts (rendered to static markup). */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ManualPayoutLabel } from "./ManualPayoutLabel";

const render = (props: { rules?: unknown; note?: string }) => renderToStaticMarkup(createElement(ManualPayoutLabel, props));

describe("the admin page's manual one-off label", () => {
  it("labels a manual one-off and shows its approval note", () => {
    const html = render({ rules: "manual-oneoff-2026-12", note: "Approved by Soso: pre-v2 referrals, all joiners" });
    expect(html).toContain(">Manual one-off<");
    expect(html).toContain("Approved by Soso: pre-v2 referrals, all joiners");
    expect(html).toContain("aren&#x27;t re-checked against the referral rules");
  });

  it("says so when no note was saved", () => {
    expect(render({ rules: "manual-oneoff-2026-12" })).toContain("No approval note was saved with this request.");
  });

  it("shows nothing for a request the player made", () => {
    expect(render({ rules: 2, note: "duplicate wallets" })).toBe("");
    expect(render({})).toBe("");
  });
});
