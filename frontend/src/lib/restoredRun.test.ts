import { describe, expect, it } from "vitest";
import { keccak256 } from "viem";
import { isNewBest, restoredRunVerdict } from "./restoredRun";
import { SESSION_LIMIT_SECS } from "./sessionExpiry";

const SEED = `0x${"ab".repeat(32)}` as const;
const OTHER_SEED = `0x${"cd".repeat(32)}` as const;
const HASH = keccak256(SEED);
const NOW = 1_800_000_000;
const RECENT = NOW - 10 * 60; // session started 10 minutes ago
const OLD = NOW - SESSION_LIMIT_SECS - 60; // started just past the 2-hour window

const base = {
  seed: SEED,
  score: 676,
  highestTile: 64,
  nowSecs: NOW,
  chainBestScore: 5736n,
};

describe("restoredRunVerdict", () => {
  it("waits until the chain session has been read", () => {
    expect(restoredRunVerdict({ ...base, session: undefined })).toBe("wait");
  });

  it("shows an unsaved run as a pill when its session is still open", () => {
    expect(restoredRunVerdict({ ...base, session: { active: true, startTime: RECENT, seedHash: HASH } })).toBe("pill");
  });

  it("treats a run whose session has passed two hours as expired", () => {
    expect(restoredRunVerdict({ ...base, session: { active: true, startTime: OLD, seedHash: HASH } })).toBe("expired");
  });

  it("drops a run as saved when its session closed inside the window", () => {
    expect(restoredRunVerdict({ ...base, session: { active: false, startTime: RECENT, seedHash: HASH } })).toBe("saved");
  });

  it("drops a run as saved when the chain best is exactly its score", () => {
    expect(restoredRunVerdict({ ...base, chainBestScore: 676n, session: { active: false, startTime: OLD, seedHash: HASH } })).toBe("saved");
  });

  it("gives one expired note when the session belongs to another game and nothing shows a save", () => {
    expect(restoredRunVerdict({ ...base, session: { active: true, startTime: RECENT, seedHash: keccak256(OTHER_SEED) } })).toBe("expired");
  });

  it("treats a timed-out read as an unsaved pill, not as saved", () => {
    expect(restoredRunVerdict({ ...base, session: undefined, readTimedOut: true })).toBe("pill");
  });
});

describe("isNewBest", () => {
  it("never shows the badge while the chain best is not loaded", () => {
    expect(isNewBest(676, null)).toBe(false);
  });

  it("is not new when the run is below the on-chain best (the 676 vs 5,736 case)", () => {
    expect(isNewBest(676, 5736)).toBe(false);
  });

  it("is new when the run beats the on-chain best", () => {
    expect(isNewBest(6000, 5736)).toBe(true);
  });

  it("is not new for a zero score", () => {
    expect(isNewBest(0, 0)).toBe(false);
  });
});
