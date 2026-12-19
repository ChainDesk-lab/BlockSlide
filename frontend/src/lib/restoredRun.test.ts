import { describe, expect, it } from "vitest";
import { keccak256 } from "viem";
import { isNewBest, restoredRunVerdict } from "./restoredRun";
import { SESSION_LIMIT_SECS } from "./sessionExpiry";

const SEED = `0x${"ab".repeat(32)}` as const;
const OTHER_SEED = `0x${"cd".repeat(32)}` as const;
const HASH = keccak256(SEED);
const NOW = 1_800_000_000;
const RECENT = NOW - 10 * 60; // session started 10 minutes ago
const OLD = NOW - SESSION_LIMIT_SECS - 60; // started just past the 2-hour limit

const base = { seed: SEED, nowSecs: NOW };

describe("restoredRunVerdict", () => {
  it("waits until the chain session has been read", () => {
    expect(restoredRunVerdict({ ...base, session: undefined })).toBe("wait");
  });

  it("shows an unsaved run as a pill when its session is open and inside the window", () => {
    expect(restoredRunVerdict({ ...base, session: { active: true, startTime: RECENT, seedHash: HASH } })).toBe("pill");
  });

  it("gives the one note only when the session is still active and past SESSION_TIMEOUT", () => {
    expect(restoredRunVerdict({ ...base, session: { active: true, startTime: OLD, seedHash: HASH } })).toBe("expired");
  });

  it("drops a run silently when its session closed inside the window (it was submitted)", () => {
    expect(restoredRunVerdict({ ...base, session: { active: false, startTime: RECENT, seedHash: HASH } })).toBe("saved");
  });

  it("drops a run silently when it was saved earlier, is older than 2 hours, and the best has since moved on", () => {
    expect(restoredRunVerdict({ ...base, session: { active: false, startTime: OLD, seedHash: HASH } })).toBe("saved");
  });

  it("drops a run silently when the open session belongs to another game (this run was replaced)", () => {
    expect(restoredRunVerdict({ ...base, session: { active: true, startTime: RECENT, seedHash: keccak256(OTHER_SEED) } })).toBe("saved");
  });

  it("treats a timed-out read as an unsaved pill, not as saved", () => {
    expect(restoredRunVerdict({ ...base, session: undefined, readTimedOut: true })).toBe("pill");
  });
});

describe("isNewBest", () => {
  it("never shows the badge when the best was not read at start", () => {
    expect(isNewBest(676, null)).toBe(false);
  });

  it("is not new when the run is below the best read at start", () => {
    expect(isNewBest(676, 5736)).toBe(false);
  });

  it("is new when the run beats the best read at start", () => {
    expect(isNewBest(6000, 5736)).toBe(true);
  });

  it("is not new for a zero score", () => {
    expect(isNewBest(0, 0)).toBe(false);
  });
});
