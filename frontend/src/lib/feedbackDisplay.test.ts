import { describe, expect, it } from "vitest";
import { FEEDBACK_CAMPAIGN } from "../config/campaigns";
import { OPTION_ICON, PLACEHOLDER } from "./feedbackDisplay";

describe("option icons", () => {
  it("every option in the campaign has an icon, so a new option is caught here", () => {
    const missing = FEEDBACK_CAMPAIGN.questions.flatMap((q) =>
      q.kind === "single" || q.kind === "multi" ? q.options.filter((o) => !(o in OPTION_ICON)) : [],
    );
    expect(missing).toEqual([]);
  });
});

describe("text placeholders", () => {
  it("every text question has a placeholder", () => {
    for (const q of FEEDBACK_CAMPAIGN.questions) {
      if (q.kind === "text") expect(PLACEHOLDER[q.id], q.id).toBeTruthy();
    }
  });
  it("the Q7 hint gives the examples", () => {
    expect(PLACEHOLDER.q7).toContain("more daily challenges");
  });
});
