// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import { Test, Vm } from "forge-std/Test.sol";
import { Game2048 } from "./Game2048.sol";
import { MockERC20 } from "./test/MockERC20.sol";
import { MockIdentity } from "./test/MockIdentity.sol";
import { ERC1967Proxy } from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";

/// An identity contract whose check always reverts (a broken or paused identity).
contract RevertingIdentity {
    function isWhitelisted(address) external pure returns (bool) {
        revert("identity down");
    }
}

/// V7/V8: the daily game reward (earned at submit in V8), the milestone switch, and the shop treasury.
contract Game2048DailyRewardTest is Test {
    Game2048 game;
    MockERC20 token;
    MockIdentity id;

    address alice     = makeAddr("alice");
    address bob       = makeAddr("bob");
    address carol     = makeAddr("carol"); // never verified
    address ubi       = makeAddr("ubi");
    address treasury  = makeAddr("treasury");

    bytes32 constant SEED = bytes32(uint256(0xdeadbeef));
    bytes32 immutable SEED_HASH = keccak256(abi.encodePacked(SEED));
    uint256 constant DAILY = 25e18;

    event DailyRewardPaid(address indexed player, uint256 day, uint256 amount);
    event DailyRewardEarned(address indexed player, uint256 day, uint256 amount);
    event DailyRewardSkipped(address indexed player, uint256 day, Game2048.SkipReason reason);

    function setUp() public {
        vm.warp(10 days); // a clean UTC day boundary, well away from timestamp 0
        token = new MockERC20();
        id    = new MockIdentity();
        game  = _deploy(address(token), address(id));
        game.setTreasury(treasury);
        token.mint(address(game), 100_000e18); // the contract's G$ reward buffer
        id.whitelist(alice);
        id.whitelist(bob);
    }

    function _deploy(address tok, address idt) internal returns (Game2048) {
        Game2048 impl = new Game2048(ubi);
        ERC1967Proxy proxy = new ERC1967Proxy(address(impl), abi.encodeCall(Game2048.initialize, (tok, idt)));
        return Game2048(address(proxy));
    }

    /// A completed game: a session, then the score. Tile 128 stays below the milestone tiles.
    function _playScore(address p, uint256 score) internal {
        vm.prank(p);
        game.startSession(SEED_HASH);
        vm.prank(p);
        game.submitScore(score, 128, 100, SEED, 0);
    }

    function _play(address p) internal { _playScore(p, 1000); }

    function _start(address p) internal {
        vm.prank(p);
        game.startSession(SEED_HASH);
    }

    function _submit(address p, uint256 score) internal {
        vm.prank(p);
        game.submitScore(score, 128, 100, SEED, 0);
    }

    function _playN(address p, uint256 n) internal {
        for (uint256 i; i < n; i++) _play(p);
    }

    function _day() internal view returns (uint256) { return block.timestamp / 1 days; }

    // ─── Defaults and config ─────────────────────────────────────────────────

    function test_FreshDeployment_Defaults() public view {
        assertTrue(game.dailyRewardEnabled());
        assertEq(game.dailyRewardAmount(), 25e18);
        assertEq(game.dailyGamesPerReward(), 7);
        assertEq(game.dailyRewardsPerPlayer(), 2);
        assertEq(game.dailyRewardBudget(), 2_500e18);
        assertEq(game.minScoreToCount(), 500);
        assertTrue(game.milestoneRewardsEnabled());
        assertEq(game.treasury(), treasury);
        assertEq(game.claimWindowDays(), 7);
        assertEq(game.IMPLEMENTATION_VERSION(), 9);
    }

    function test_Config_OnlyOwner() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, bob));
        game.setDailyRewardConfig(true, 25e18, 7, 2, 2_500e18, 500);
    }

    function test_Config_RejectsZeroCadenceAmountOrBudget() public {
        vm.expectRevert(Game2048.InvalidDailyConfig.selector);
        game.setDailyRewardConfig(true, 25e18, 0, 2, 2_500e18, 500);
        vm.expectRevert(Game2048.InvalidDailyConfig.selector);
        game.setDailyRewardConfig(true, 0, 7, 2, 2_500e18, 500);
        vm.expectRevert(Game2048.InvalidDailyConfig.selector);
        game.setDailyRewardConfig(true, 25e18, 7, 2, 0, 500);
    }

    // ─── The 7th / 14th game thresholds and the per-player cap ───────────────

    function test_SeventhQualifyingGamePays_SixthDoesNot() public {
        _playN(alice, 6);
        assertEq(game.dailyRewardsEarned(alice, _day()), 0, "no reward before the 7th game");
        assertEq(game.dailyQualifyingGames(alice, _day()), 6);

        _start(alice);
        vm.expectEmit(true, false, false, true, address(game));
        emit DailyRewardEarned(alice, _day(), DAILY);
        _submit(alice, 1000);
        assertEq(token.balanceOf(alice), 0, "V8: the 7th game earns; nothing is transferred at submit");
        assertEq(game.dailyRewardsEarned(alice, _day()), 1);
    }

    function test_FourteenthPays_TwentyFirstIsCappedAtTwoPerDay() public {
        _playN(alice, 21);
        assertEq(token.balanceOf(alice), 0, "V8: earned, not paid at submit");
        assertEq(game.dailyRewardsEarned(alice, _day()), 2, "two rewards earned: the 7th and 14th games");
        assertEq(game.dailyQualifyingGames(alice, _day()), 21, "every qualifying game is still counted");
        assertEq(game.dailyBudgetSpent(_day()), 2 * DAILY);
    }

    function test_CapIsSilent_NoSkipEventAtTheCap() public {
        _playN(alice, 14);
        vm.recordLogs();
        _playN(alice, 7); // games 15-21: the 21st is a multiple of 7, but the cap is already reached
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 skipped = keccak256("DailyRewardSkipped(address,uint256,uint8)");
        for (uint256 i; i < logs.length; i++) {
            assertTrue(logs[i].topics[0] != skipped, "no skip event at the per-player cap");
        }
    }

    // ─── Day boundary (UTC) ──────────────────────────────────────────────────

    function test_CountsResetAtTheUtcDayBoundary() public {
        vm.warp((_day() + 1) * 1 days - 1); // last second of the day
        uint256 d1 = _day();
        _play(alice);
        vm.warp(block.timestamp + 1); // first second of the next day
        uint256 d2 = _day();
        _play(alice);
        assertEq(d2, d1 + 1);
        assertEq(game.dailyQualifyingGames(alice, d1), 1, "the last second counts for the earlier day");
        assertEq(game.dailyQualifyingGames(alice, d2), 1, "the first second counts for the new day");
    }

    function test_SevenGamesADay_EarnEachDay() public {
        _playN(alice, 7);
        uint256 d1 = _day();
        vm.warp(block.timestamp + 1 days);
        _playN(alice, 7);
        assertEq(token.balanceOf(alice), 0);
        assertEq(game.dailyRewardsEarned(alice, d1), 1);
        assertEq(game.dailyRewardsEarned(alice, _day()), 1);
    }

    // ─── Global daily budget ─────────────────────────────────────────────────

    function test_GlobalBudget_SkipsWithAnEvent_ThenResetsNextDay() public {
        game.setDailyRewardConfig(true, 25e18, 7, 2, 25e18, 500); // budget for one reward a day
        _playN(alice, 7);
        assertEq(game.dailyRewardsEarned(alice, _day()), 1, "the first reward fits the budget");

        _playN(bob, 6);
        _start(bob);
        vm.expectEmit(true, false, false, true, address(game));
        emit DailyRewardSkipped(bob, _day(), Game2048.SkipReason.BudgetExhausted);
        _submit(bob, 1000);
        assertEq(game.dailyRewardsEarned(bob, _day()), 0, "no reward over the budget");
        assertEq(game.bestScore(bob), 1000, "the game is still recorded");
        assertGt(game.xp(bob), 0, "XP is still awarded");

        vm.warp(block.timestamp + 1 days);
        _playN(bob, 7);
        assertEq(game.dailyRewardsEarned(bob, _day()), 1, "the budget resets at the day boundary");
    }

    // ─── Pool balance ────────────────────────────────────────────────────────

    function test_PoolBalanceTooLow_EarnsWithoutReverting_ClaimWaits() public {
        // V8: the pool is checked at claim, not at submit. An empty pool does not stop the score or the earn.
        game.withdrawTreasury(token.balanceOf(address(game)));
        _playN(alice, 6);
        _start(alice);
        vm.expectEmit(true, false, false, true, address(game));
        emit DailyRewardEarned(alice, _day(), DAILY);
        _submit(alice, 1000);
        assertEq(game.dailyRewardsEarned(alice, _day()), 1);
        assertEq(game.bestScore(alice), 1000, "the score is recorded even with no pool");
        assertEq(game.streakCount(alice), 1, "the streak still updates");
    }

    // ─── MIN_SCORE ───────────────────────────────────────────────────────────

    function test_MinScore_BelowThresholdIsNotCounted() public {
        for (uint256 i; i < 10; i++) _playScore(alice, 499);
        assertEq(game.dailyQualifyingGames(alice, _day()), 0, "499 is below the 500 minimum");
        assertEq(token.balanceOf(alice), 0);
        assertEq(game.bestScore(alice), 499, "the score itself is still recorded");
    }

    function test_MinScore_AtThresholdCounts() public {
        for (uint256 i; i < 7; i++) _playScore(alice, 500);
        assertEq(game.dailyQualifyingGames(alice, _day()), 7);
        assertEq(game.dailyRewardsEarned(alice, _day()), 1);
        assertEq(token.balanceOf(alice), 0, "V8: earned at submit, paid by claim");
    }

    // ─── Verification ────────────────────────────────────────────────────────

    function test_UnverifiedPlayer_IsNotCountedAndNeverPaid() public {
        _playN(carol, 14);
        assertEq(game.dailyQualifyingGames(carol, _day()), 0, "unverified games aren't counted");
        assertEq(game.dailyRewardsPaid(carol, _day()), 0);
        assertEq(token.balanceOf(carol), 0);
        assertEq(game.bestScore(carol), 1000, "but the score is recorded");
    }

    function test_IdentityReverting_SkipsTheRewardAndSubmitStillSucceeds() public {
        game.setMilestoneRewardsEnabled(false); // isolate the daily path
        game.setTokens(address(token), address(new RevertingIdentity()));
        _start(alice);
        vm.expectEmit(true, false, false, true, address(game));
        emit DailyRewardSkipped(alice, _day(), Game2048.SkipReason.IdentityUnavailable);
        _submit(alice, 1000);
        assertEq(game.bestScore(alice), 1000, "submitScore did not revert");
        assertEq(game.dailyQualifyingGames(alice, _day()), 0);
    }

    function test_IdentityWithNoCode_SkipsTheRewardAndSubmitStillSucceeds() public {
        game.setMilestoneRewardsEnabled(false);
        game.setTokens(address(token), makeAddr("notAContract"));
        _start(alice);
        vm.expectEmit(true, false, false, true, address(game));
        emit DailyRewardSkipped(alice, _day(), Game2048.SkipReason.IdentityUnavailable);
        _submit(alice, 1000);
        assertEq(game.bestScore(alice), 1000, "submitScore did not revert");
    }

    // ─── Switch ──────────────────────────────────────────────────────────────

    function test_DailyRewardSwitchOff_PaysAndCountsNothing() public {
        game.setDailyRewardConfig(false, 25e18, 7, 2, 2_500e18, 500);
        _playN(alice, 14);
        assertEq(token.balanceOf(alice), 0);
        assertEq(game.dailyQualifyingGames(alice, _day()), 0);
        assertEq(game.bestScore(alice), 1000);
    }

    // ─── Progress view ───────────────────────────────────────────────────────

    function test_DailyProgress_ReportsTodaysNumbers() public {
        _playN(alice, 3);
        Game2048.DailyProgress memory p = game.dailyProgress(alice);
        assertEq(p.day, _day());
        assertTrue(p.enabled);
        assertEq(p.gamesToday, 3);
        assertEq(p.gamesPerReward, 7);
        assertEq(p.rewardsPaidToday, 0);
        assertEq(p.rewardsPerPlayer, 2);
        assertEq(p.rewardAmount, 25e18);
        assertEq(p.minScore, 500);
        assertEq(p.budgetLeftToday, 2_500e18);
        assertEq(p.poolBalance, token.balanceOf(address(game)));
    }

    function test_DailyProgress_BudgetLeftFallsAsRewardsPay() public {
        _playN(alice, 7);
        assertEq(game.dailyProgress(alice).budgetLeftToday, 2_500e18 - DAILY);
    }

    // ─── Milestones: the switch ──────────────────────────────────────────────

    function test_MilestonesPay_WhenEnabled_Regression() public {
        vm.prank(alice);
        game.startSession(SEED_HASH);
        vm.prank(alice);
        game.submitScore(1000, 256, 100, SEED, 0);
        assertEq(token.balanceOf(alice), game.REWARD_256(), "the 256 milestone still pays");
    }

    function test_MilestonesOff_PayNothingAndCheckNothing() public {
        game.setMilestoneRewardsEnabled(false);
        game.setTokens(address(token), address(new RevertingIdentity()));
        vm.prank(alice);
        game.startSession(SEED_HASH);
        vm.prank(alice);
        game.submitScore(1000, 2048, 100, SEED, 0); // would revert on the identity call if milestones ran
        assertEq(game.claimedMilestones(alice), 0);
        assertEq(game.bestScore(alice), 1000);
    }

    // ─── Shop treasury ───────────────────────────────────────────────────────

    function test_Shop_SplitsFivePercentToUbi_RestToTreasury() public {
        address buyer = makeAddr("buyer");
        token.mint(buyer, 1_000e18);
        vm.prank(buyer);
        token.approve(address(game), type(uint256).max);
        uint256 contractBefore = token.balanceOf(address(game));
        vm.prank(buyer);
        game.buyStreakShield(); // 25 G$
        assertEq(token.balanceOf(ubi), 1.25e18, "UBI: 5%");
        assertEq(token.balanceOf(treasury), 23.75e18, "treasury: 95%");
        assertEq(token.balanceOf(address(game)), contractBefore, "the contract receives none of a purchase");
    }

    function test_Shop_RevertsCleanlyWhenTreasuryUnset() public {
        Game2048 g = _deploy(address(token), address(id)); // treasury never set
        address buyer = makeAddr("buyer2");
        token.mint(buyer, 1_000e18);
        vm.prank(buyer);
        token.approve(address(g), type(uint256).max);
        vm.prank(buyer);
        vm.expectRevert(Game2048.TreasuryNotSet.selector);
        g.buyStreakShield();
        assertEq(token.balanceOf(buyer), 1_000e18, "nothing was charged");
        assertEq(token.balanceOf(ubi), 0, "no UBI contribution");
        assertEq(token.balanceOf(address(0)), 0, "nothing sent to address(0)");
        assertEq(g.shieldCount(buyer), 0);
    }

    function test_SetTreasury_RejectsZeroAndSelf() public {
        vm.expectRevert(Game2048.InvalidTreasury.selector);
        game.setTreasury(address(0));
        vm.expectRevert(Game2048.InvalidTreasury.selector);
        game.setTreasury(address(game));
    }

    function test_SetTreasury_OnlyOwner() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, bob));
        game.setTreasury(bob);
    }

    // ─── initializeV7 (the upgrade's reinitializer) ──────────────────────────

    /// The live proxy is at initializer version 1 (a V6 deployment). Simulated here with a fresh proxy,
    /// which is also at version 1 after initialize.
    function test_InitializeV7_OnlyOwner() public {
        Game2048 g = _deploy(address(token), address(id));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, bob));
        g.initializeV7(treasury);
    }

    function test_InitializeV7_RunsOnce_AndDisablesMilestones() public {
        Game2048 g = _deploy(address(token), address(id));
        assertTrue(g.milestoneRewardsEnabled());
        g.initializeV7(treasury);
        assertFalse(g.milestoneRewardsEnabled(), "milestones off after the upgrade");
        assertEq(g.treasury(), treasury);
        vm.expectRevert(); // reinitializer(7) already ran
        g.initializeV7(bob);
    }

    function test_InitializeV7_RejectsZeroTreasury() public {
        Game2048 g = _deploy(address(token), address(id));
        vm.expectRevert(Game2048.InvalidTreasury.selector);
        g.initializeV7(address(0));
    }

    function test_InitializeV7_OnlyTheOwnerCanRunIt() public {
        // An attacker who reaches initializeV7 first is refused; the owner's call then succeeds.
        Game2048 g = _deploy(address(token), address(id));
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, carol));
        g.initializeV7(carol);
        g.initializeV7(treasury);
        assertEq(g.treasury(), treasury);
    }
}
