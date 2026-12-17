import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The widget reads dailyProgress through wagmi. Each test sets what that read returns.
const read = vi.hoisted(() => ({
  state: { data: undefined as unknown, isLoading: false, status: "pending" as string, options: undefined as unknown },
  address: "0x1111111111111111111111111111111111111111" as string | undefined,
}));

vi.mock("wagmi", () => ({
  useReadContract: (args: { query?: unknown }) => {
    read.state.options = args;
    return { data: read.state.data, isLoading: read.state.isLoading, status: read.state.status, refetch: () => undefined };
  },
}));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ address: read.address }) }));

import DailyRewardProgress from "./DailyRewardProgress";

const DAY = 1_000n;
const G = 10n ** 18n;
const enabledProgress = {
  day: DAY,
  enabled: true,
  gamesToday: 3n,
  gamesPerReward: 7n,
  rewardsPaidToday: 0n,
  rewardsPerPlayer: 2n,
  rewardAmount: 25n * G,
  minScore: 500n,
  budgetLeftToday: 2_500n * G,
  poolBalance: 10_000n * G,
};

const render = () => renderToStaticMarkup(createElement(DailyRewardProgress));

describe("DailyRewardProgress", () => {
  let consoleSpies: ReturnType<typeof vi.spyOn>[];

  beforeEach(() => {
    read.address = "0x1111111111111111111111111111111111111111";
    read.state = { data: undefined, isLoading: false, status: "pending", options: undefined };
    consoleSpies = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")];
  });

  afterEach(() => {
    consoleSpies.forEach((s) => s.mockRestore());
  });

  it("before the V7 upgrade (dailyProgress reverts): renders nothing and shows no error", () => {
    // wagmi reports the revert as an error state with no data.
    read.state = { data: undefined, isLoading: false, status: "error", options: undefined };

    expect(render()).toBe("");
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it("does not retry the read, so a pre-upgrade revert is asked once, not on every mount", () => {
    read.state = { data: undefined, isLoading: false, status: "error", options: undefined };
    render();

    const query = (read.state.options as { query: { retry?: unknown } }).query;
    expect(query.retry).toBe(false);
  });

  it("renders nothing while the read is loading", () => {
    read.state = { data: undefined, isLoading: true, status: "pending", options: undefined };

    expect(render()).toBe("");
  });

  it("renders nothing when there is no signed-in address (the read is disabled)", () => {
    read.address = undefined;
    read.state = { data: enabledProgress, isLoading: false, status: "success", options: undefined };

    expect(render()).toBe("");
  });

  it("renders nothing when the daily reward is switched off on the contract", () => {
    read.state = { data: { ...enabledProgress, enabled: false }, isLoading: false, status: "success", options: undefined };

    expect(render()).toBe("");
  });

  it("renders the progress card once the upgraded contract answers", () => {
    read.state = { data: enabledProgress, isLoading: false, status: "success", options: undefined };

    const html = render();
    expect(html).toContain("Daily reward");
    expect(html).toContain("3/7 games today: 4 more for 25 G$");
    expect(html).toContain("2,500 G$ left in today");
  });
});
