// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import { Test } from "forge-std/Test.sol";
import { BlockSlideStreakBadges, IGame2048Streak } from "./BlockSlideStreakBadges.sol";

interface IGame2048Live {
    function streakCount(address player) external view returns (uint256);
    function IMPLEMENTATION_VERSION() external view returns (uint256);
}

/// The streak-badge contract against the LIVE Game2048 proxy on a Celo mainnet fork.
///
/// Skipped unless CELO_RPC_URL is set, so the default `forge test` needs no network:
///   CELO_RPC_URL=https://forno.celo.org forge test --match-path contracts/BlockSlideStreakBadgesFork.t.sol -vv
///
/// Optional: STREAK_PLAYER=0x... names a wallet whose streak is at least 3 at the pinned block. Without it, the
/// claim-path test is skipped (the constructor and the revert-below-tier checks still run).
contract BlockSlideStreakBadgesForkTest is Test {
    address constant PROXY = 0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6;
    /// Pinned so the reads are reproducible. Near the 14-day scan head (85,687,212 at the time of writing).
    uint256 constant PIN_BLOCK = 85_680_000;

    IGame2048Live game;
    BlockSlideStreakBadges badges;
    address owner = makeAddr("owner");

    function setUp() public {
        string memory url = vm.envOr("CELO_RPC_URL", string(""));
        if (bytes(url).length == 0) vm.skip(true);
        vm.createSelectFork(url, PIN_BLOCK);
        game = IGame2048Live(PROXY);
        badges = new BlockSlideStreakBadges(IGame2048Streak(PROXY), owner, "ipfs://example/streak/");
    }

    function test_Fork_ConstructorReadsLiveProxy() public view {
        assertEq(address(badges.game()), PROXY);
        assertEq(badges.owner(), owner);
        // A wallet with no streak reads 0 through the live proxy.
        assertEq(game.streakCount(address(0xBEEF)), 0);
        assertEq(game.IMPLEMENTATION_VERSION() >= 8, true, "live proxy is V8 or later");
    }

    function test_Fork_ClaimBelowStreakReverts() public {
        address nobody = makeAddr("nobody-claim");
        vm.prank(nobody);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.StreakBelowTier.selector, 3, 0));
        badges.claim(3);
    }

    function test_Fork_ClaimMatchesLiveStreak() public {
        address player = vm.envOr("STREAK_PLAYER", address(0));
        if (player == address(0)) vm.skip(true);

        uint256 streak = game.streakCount(player);
        if (streak < 3) vm.skip(true);

        // Every tier at or below the live streak is claimable, once each.
        uint256[4] memory tiers = [uint256(3), 7, 14, 30];
        for (uint256 i = 0; i < tiers.length; i++) {
            if (streak >= tiers[i]) _claimOnce(player, tiers[i]);
        }

        // The next tier above the live streak is refused, and the error carries the live streak.
        for (uint256 i = 0; i < tiers.length; i++) {
            if (streak < tiers[i]) {
                vm.prank(player);
                vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.StreakBelowTier.selector, tiers[i], streak));
                badges.claim(tiers[i]);
                break;
            }
        }
    }

    function _claimOnce(address player, uint256 tier) internal {
        if (badges.balanceOf(player, tier) != 0) return;
        vm.prank(player);
        badges.claim(tier);
        assertEq(badges.balanceOf(player, tier), 1, "claimed once");
        vm.prank(player);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.AlreadyClaimed.selector, tier));
        badges.claim(tier);
    }
}
