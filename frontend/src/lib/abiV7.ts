// V7 contract functions (Game2048 daily game reward). Merged into GAME2048_MERGED_ABI in abiMerged.ts.
export const GAME2048_V7_FUNCTIONS = [
  {
    name: "dailyProgress",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "player", type: "address" }],
    outputs: [{
      name: "p",
      type: "tuple",
      internalType: "struct Game2048.DailyProgress",
      components: [
        { name: "day", type: "uint256" },
        { name: "enabled", type: "bool" },
        { name: "gamesToday", type: "uint256" },
        { name: "gamesPerReward", type: "uint256" },
        { name: "rewardsPaidToday", type: "uint256" },
        { name: "rewardsPerPlayer", type: "uint256" },
        { name: "rewardAmount", type: "uint256" },
        { name: "minScore", type: "uint256" },
        { name: "budgetLeftToday", type: "uint256" },
        { name: "poolBalance", type: "uint256" },
      ],
    }],
  },
] as const;
