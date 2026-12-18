import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { undoClaimBlocker } from "./undoAvailability";

describe("undoClaimBlocker (fail-closed submit)", () => {
  it("lets a game with no undos through, whatever the availability", () => {
    expect(undoClaimBlocker(0, false)).toBeNull();
    expect(undoClaimBlocker(0, true)).toBeNull();
  });

  it("lets a game with undos through when undo-at-submit is available", () => {
    expect(undoClaimBlocker(3, true)).toBeNull();
  });

  it("refuses a game with undos when undo-at-submit is not available, and says nothing was charged", () => {
    const msg = undoClaimBlocker(2, false);
    expect(msg).toContain("This game used 2 undos");
    expect(msg).toContain("Nothing was submitted and nothing was charged");
  });

  it("uses the singular for one undo", () => {
    expect(undoClaimBlocker(1, false)).toContain("This game used 1 undo,");
  });

  it("never allows a plain-score submit while undos are unsettled (the fail-closed rule)", () => {
    for (let n = 1; n <= 5; n++) expect(undoClaimBlocker(n, false)).not.toBeNull();
  });
});

describe("submit wiring for the fail-closed guard", () => {
  const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8");

  it("App passes the undo count and the availability flag, with no zeroing ternary", () => {
    const app = read("App.tsx");
    expect(app).toMatch(/submitScore\(state, \(seed as `0x\$\{string\}` \| null\) \?\? null, undosUsed, undo\.available\)/);
    expect(app).not.toMatch(/undo\.available \? undosUsed : 0/);
  });

  it("the hook checks the blocker before anything else is sent, and returns without submitting", () => {
    const hook = read("hooks/useGameSession.ts");
    const guard = hook.indexOf("undoClaimBlocker(undosUsed, undoAtSubmitAvailable)");
    const seedCheck = hook.indexOf("if (!seed) {", guard);
    expect(guard).toBeGreaterThan(0);
    expect(seedCheck).toBeGreaterThan(guard);
    expect(hook.slice(guard, seedCheck)).toMatch(/setError\(undoBlocker\);\s*return;/);
  });
});
