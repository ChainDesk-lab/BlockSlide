import { describe, expect, it } from "vitest";
import { nextMulti } from "./FeedbackCard";

const q = { exclusive: "Nothing, I'm happy" };

describe("exclusive option in a multi-choice question", () => {
  it("picking the exclusive option clears the others", () => {
    expect(nextMulti(["Gas or wallet problems", "Rewards feel too small"], "Nothing, I'm happy", q)).toEqual(["Nothing, I'm happy"]);
  });
  it("picking any other option clears the exclusive one", () => {
    expect(nextMulti(["Nothing, I'm happy"], "Gas or wallet problems", q)).toEqual(["Gas or wallet problems"]);
  });
  it("unticking an option removes just that one", () => {
    expect(nextMulti(["Gas or wallet problems", "Rewards feel too small"], "Gas or wallet problems", q)).toEqual(["Rewards feel too small"]);
  });
  it("without an exclusive option, picks simply accumulate", () => {
    expect(nextMulti(["A"], "B", {})).toEqual(["A", "B"]);
  });
});
