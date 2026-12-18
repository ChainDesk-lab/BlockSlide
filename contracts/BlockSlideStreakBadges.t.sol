// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import { Test } from "forge-std/Test.sol";
import { IERC1155Errors } from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { BlockSlideStreakBadges, IGame2048Streak } from "./BlockSlideStreakBadges.sol";
import { MockGameStats } from "./test/MockGameStats.sol";

contract BlockSlideStreakBadgesTest is Test {
    BlockSlideStreakBadges badges;
    MockGameStats stats;
    address owner = makeAddr("safe");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    string constant BASE = "https://blockslide.app/badges/streak/";

    function setUp() public {
        stats = new MockGameStats();
        badges = new BlockSlideStreakBadges(IGame2048Streak(address(stats)), owner, BASE);
    }

    // ─── Claims ───────────────────────────────────────────────────────────────

    function test_ClaimAtExactTier_Succeeds() public {
        stats.setStreak(alice, 3);
        vm.prank(alice);
        badges.claim(3);
        assertEq(badges.balanceOf(alice, 3), 1);
        assertTrue(badges.hasBadge(alice, 3));
    }

    function test_ClaimBelowTier_Reverts() public {
        stats.setStreak(alice, 6);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.StreakBelowTier.selector, 7, 6));
        badges.claim(7);
    }

    function test_NoStreak_CannotClaimAnyTier() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.StreakBelowTier.selector, 3, 0));
        badges.claim(3);
        vm.stopPrank();
    }

    function test_UnknownTier_Reverts() public {
        stats.setStreak(alice, 100);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.UnknownTier.selector, 5));
        badges.claim(5);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.UnknownTier.selector, 0));
        badges.claim(0);
        vm.stopPrank();
    }

    function test_OncePerTierPerWallet() public {
        stats.setStreak(alice, 14);
        vm.startPrank(alice);
        badges.claim(7);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.AlreadyClaimed.selector, 7));
        badges.claim(7);
        vm.stopPrank();
    }

    function test_TiersAreIndependent() public {
        stats.setStreak(alice, 30);
        vm.startPrank(alice);
        badges.claim(3);
        badges.claim(7);
        badges.claim(14);
        badges.claim(30);
        vm.stopPrank();
        assertEq(badges.balanceOf(alice, 3) + badges.balanceOf(alice, 7) + badges.balanceOf(alice, 14) + badges.balanceOf(alice, 30), 4);
    }

    function test_ClaimedBadgeStaysAfterStreakEnds() public {
        stats.setStreak(alice, 7);
        vm.prank(alice);
        badges.claim(7);
        stats.setStreak(alice, 0);
        assertTrue(badges.hasBadge(alice, 7));
        assertEq(badges.balanceOf(alice, 7), 1);
        // but a tier the streak no longer reaches can't be claimed any more
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.StreakBelowTier.selector, 3, 0));
        badges.claim(3);
    }

    function test_EventEmitted() public {
        stats.setStreak(alice, 3);
        vm.expectEmit(true, true, false, true, address(badges));
        emit BlockSlideStreakBadges.BadgeClaimed(alice, 3, 3);
        vm.prank(alice);
        badges.claim(3);
    }

    /// Eligibility matches the rule for every streak and tier: claimable iff streak >= tier and tier is a tier.
    function testFuzz_ClaimRule(uint8 streakRaw, uint8 tierRaw) public {
        uint256 streak = streakRaw;
        uint256 tier = tierRaw;
        stats.setStreak(alice, streak);
        bool isTier = badges.isTier(tier);
        bool shouldClaim = isTier && streak >= tier;
        assertEq(badges.isClaimable(alice, tier), shouldClaim);
        if (shouldClaim) {
            vm.prank(alice);
            badges.claim(tier);
            assertEq(badges.balanceOf(alice, tier), 1);
        } else if (!isTier) {
            vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.UnknownTier.selector, tier));
            vm.prank(alice);
            badges.claim(tier);
        } else {
            vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.StreakBelowTier.selector, tier, streak));
            vm.prank(alice);
            badges.claim(tier);
        }
    }

    // ─── Soulbound ────────────────────────────────────────────────────────────

    function test_CannotTransfer() public {
        stats.setStreak(alice, 3);
        vm.prank(alice);
        badges.claim(3);
        vm.prank(alice);
        vm.expectRevert(BlockSlideStreakBadges.Soulbound.selector);
        badges.safeTransferFrom(alice, bob, 3, 1, "");
    }

    function test_CannotBatchTransfer() public {
        stats.setStreak(alice, 3);
        vm.prank(alice);
        badges.claim(3);
        uint256[] memory ids = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        ids[0] = 3;
        amounts[0] = 1;
        vm.prank(alice);
        vm.expectRevert(BlockSlideStreakBadges.Soulbound.selector);
        badges.safeBatchTransferFrom(alice, bob, ids, amounts, "");
    }

    function test_CannotApprove() public {
        vm.prank(alice);
        vm.expectRevert(BlockSlideStreakBadges.Soulbound.selector);
        badges.setApprovalForAll(bob, true);
    }

    function test_CannotMintToSomeoneElse() public {
        // The only mint path is claim(), which mints to msg.sender with the streak check. Bob has no streak.
        stats.setStreak(alice, 30);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideStreakBadges.StreakBelowTier.selector, 3, 0));
        badges.claim(3);
        assertEq(badges.balanceOf(alice, 3), 0);
    }

    // ─── Owner ────────────────────────────────────────────────────────────────

    function test_OwnerIsTheSafeFromConstruction() public view {
        assertEq(badges.owner(), owner);
    }

    function test_OwnerCanSetMetadataBase() public {
        vm.prank(owner);
        badges.setMetadataBase("https://example.com/new/");
        assertEq(badges.uri(7), "https://example.com/new/7.json");
    }

    function test_NonOwnerCannotSetMetadataBase() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        badges.setMetadataBase("https://evil.example/");
    }

    function test_Uri_IsBasePlusTierJson() public view {
        assertEq(badges.uri(14), string.concat(BASE, "14.json"));
        assertEq(badges.uri(30), string.concat(BASE, "30.json"));
    }

    function test_Constructor_RejectsNonContractGame() public {
        vm.expectRevert(BlockSlideStreakBadges.GameNotContract.selector);
        new BlockSlideStreakBadges(IGame2048Streak(alice), owner, BASE);
    }

    function test_ConstantsAreTheFourTiers() public view {
        assertEq(badges.TIER_3(), 3);
        assertEq(badges.TIER_7(), 7);
        assertEq(badges.TIER_14(), 14);
        assertEq(badges.TIER_30(), 30);
        assertTrue(badges.isTier(14));
        assertFalse(badges.isTier(10));
    }
}
