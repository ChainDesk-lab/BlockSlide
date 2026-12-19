import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Every route that confirms a submit (receipt, chain check, Check again, recovered save) must send the run with
// its scoreSubmitted event. The celebration reads the score from that event, so a route that forgets it would
// celebrate the wrong score, or none. These checks read the source, so a new route can't skip it silently.
const hook = readFileSync(join(__dirname, "..", "hooks", "useGameSession.ts"), "utf8");
const css = readFileSync(join(__dirname, "..", "styles", "game-feel.css"), "utf8");
const app = readFileSync(join(__dirname, "..", "App.tsx"), "utf8");

describe("every confirmed-submit route reaches the celebration with the run", () => {
  it("each finishSubmitted call passes the run (hash, then the saved run)", () => {
    const calls = [...hook.matchAll(/finishSubmitted\(([^)]*\)?)\)/g)].map((m) => m[0]);
    // Two sites: the normal send (its receipt or the chain check, decided by settle) and Check again / a recovered save.
    expect(calls.length).toBe(2);
    for (const c of calls) expect(c).toMatch(/finishSubmitted\(\s*[\w.]+\s*,\s*savedRunOf\(/);
  });

  it("the scoreSubmitted event carries the run, so the celebration never reads live game state", () => {
    expect(hook).toMatch(/new CustomEvent\("scoreSubmitted", \{ detail: \{ txHash: hash, timestamp: Date\.now\(\), route, \.\.\.run \} \}\)/);
  });

  it("every confirmed save names its route, so the Preview log shows which success path fired", () => {
    expect(hook).toMatch(/finishSubmitted\(pending\.hash, savedRunOf\(pending\), "recovered-saved"\)/);
    expect(hook).toMatch(/finishSubmitted\(hash, savedRunOf\(sent\), "receipt-saved"\)/);
  });

  it("a confirmed save cannot be undone by a lagging session read (done is not moved back to active)", () => {
    expect(hook).toMatch(/phaseRef\.current === "idle" \|\| phaseRef\.current === "starting"\) \{/);
    expect(hook).not.toMatch(/phaseRef\.current === "done" \|\| phaseRef\.current === "starting"/);
  });
});

describe("Pip motion stays under 600 ms and turns off for reduced motion", () => {
  function durationOf(selector: string): number {
    const block = css.match(new RegExp(`${selector.replace(/\./g, "\\.")}\\s*\\{[^}]*animation:[^;]*;`))?.[0] ?? "";
    expect(block, `missing animation for ${selector}`).not.toBe("");
    // The longest single-run duration of the animation shorthand (e.g. "0.56s"), ignoring infinite loops.
    const runs = block.match(/animation:\s*([^;]*)/)![1].split(",").map((r) => r.trim());
    return Math.max(...runs.filter((r) => !/infinite/.test(r)).map((r) => {
      const m = r.match(/([\d.]+)(ms|s)\b/);
      return m ? (m[2] === "s" ? Number(m[1]) * 1000 : Number(m[1])) : 0;
    }));
  }

  it("each one-off action runs in 600 ms or less", () => {
    for (const sel of [".pip--best", ".pip--better", ".pip--lower", ".pip--reward", ".pip--saving"]) {
      expect(durationOf(sel)).toBeLessThanOrEqual(600);
    }
  });

  it("sparkles and coin fly finish within 600 ms", () => {
    expect(durationOf(".fx-spark")).toBeLessThanOrEqual(600);
    expect(durationOf(".fx-fly-coin")).toBeLessThanOrEqual(600);
  });

  it("reduced motion turns every Pip action and the particles off", () => {
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce) {\n  .pip, .pip--idle"));
    expect(reduced).toContain(".pip--best");
    expect(reduced).toContain(".pip--idle");
    expect(reduced).toMatch(/animation:\s*none\s*!important/);
    expect(reduced).toMatch(/\.fx-sparks, \.fx-fly \{ display: none; \}/);
  });

  it("the game-over sheet stays on the celebration once a confirmed save exists", () => {
    expect(app).toMatch(/const sheetStage = gameEnded && !restoreHold\s*\?\s*\(celeb \? "done"/);
  });
});
