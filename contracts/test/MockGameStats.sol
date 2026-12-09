// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// Stand-in for the two Game2048 getters BlockSlideBadges reads, with setters for tests.
contract MockGameStats {
    mapping(address => uint32) public bestTile;
    mapping(address => uint256) public streakCount;

    function setBestTile(address player, uint32 tile) external {
        bestTile[player] = tile;
    }

    function setStreak(address player, uint256 streak) external {
        streakCount[player] = streak;
    }
}
