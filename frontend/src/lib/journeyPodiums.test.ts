import { describe, expect, it } from "vitest";
import { bounties, type Bounty } from "../config/bounties";
import { podiumCount } from "./journeyPodiums";

describe("podiumCount", () => {
  const winner = "0x00C8279d4B7289b386b60B516151aD54c0cb26C7"; // 1234, place 1 in the config

  it("counts the wallet's confirmed places, in any address case", () => {
    expect(podiumCount(winner)).toBeGreaterThanOrEqual(1);
    expect(podiumCount(winner.toLowerCase())).toBe(podiumCount(winner));
  });

  it("counts one per place across bounties, and zero for a wallet with none", () => {
    const list = [
      { id: "a", confirmedWinners: [{ place: 1, address: "0xAbC", username: "x" }, { place: 2, address: "0xdef", username: "y" }] },
      { id: "b", confirmedWinners: [{ place: 3, address: "0xabc", username: "x" }] },
      { id: "c" },
    ] as unknown as Bounty[];
    expect(podiumCount("0xABC", list)).toBe(2);
    expect(podiumCount("0x999", list)).toBe(0);
    expect(bounties.length).toBeGreaterThan(0);
  });
});
