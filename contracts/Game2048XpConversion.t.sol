// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import { Test } from "forge-std/Test.sol";
import { StdInvariant } from "forge-std/StdInvariant.sol";
import { Game2048 } from "./Game2048.sol";
import { MockERC20 } from "./test/MockERC20.sol";
import { MockIdentity } from "./test/MockIdentity.sol";
import { ERC1967Proxy } from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { ReentrancyGuardTransient } from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// XP to G$ conversion and the consumeUndo access fix (docs/design/XP_CONVERSION.md).
/// Parameters are the approved trial values (option B, 10 Dec 2026).
abstract contract ConversionBase is Test {
    uint256 constant POOL = 10_000e18;  // G$ per week
    uint256 constant CEIL = 4e16;       // 0.04 G$ per XP
    uint256 constant MIN  = 1_000;      // XP
    uint256 constant CAP  = 50_000;     // XP per person per week
    uint256 constant TREASURY = 66_945e18;
    uint256 constant MONDAY = 1797206400; // Mon 14 Dec 2026 00:00:00 UTC
    uint256 constant WEEK = 2972;         // its week index

    bytes32 constant SEED = bytes32(uint256(0xdeadbeef));
    bytes32 constant SEED_HASH = keccak256(abi.encodePacked(SEED));

    Game2048 game;
    MockERC20 token;
    MockIdentity id;
    address ubi = makeAddr("ubi");

    // Read-only views the contract no longer carries (they cost bytecode the upgrade can't spare).
    // These re-derive them from the public storage, the same way the app does.
    function _freeOf(Game2048 g) internal view returns (uint256) {
        return token.balanceOf(address(g)) - g.conversionReserved();
    }

    function _weekStart(uint256 week) internal pure returns (uint256) {
        return week * 1 weeks - 3 days;
    }

    function _currentWeek() internal view returns (uint256) {
        return (block.timestamp + 3 days) / 1 weeks;
    }

    function _rate(uint256 week) internal view returns (uint256) {
        (uint256 pool, uint256 totalXp, uint256 ceiling, uint256 rate, bool closed) = game.conversionWeeks(week);
        if (closed) return rate;
        if (totalXp == 0) return pool == 0 ? 0 : ceiling;
        uint256 r = pool / totalXp;
        return r > ceiling ? ceiling : r;
    }

    function _claimable(address player, uint256[] memory weeks_) internal view returns (uint256 total) {
        uint256 now_ = (block.timestamp + 3 days) / 1 weeks;
        for (uint256 i = 0; i < weeks_.length; i++) {
            if (weeks_[i] >= now_) continue;
            total += game.convertedXp(weeks_[i], player) * _rate(weeks_[i]);
        }
    }

    function _deployGame(address tok) internal returns (Game2048) {
        Game2048 impl = new Game2048(ubi);
        Game2048 g = Game2048(address(new ERC1967Proxy(address(impl), abi.encodeCall(Game2048.initialize, (tok, address(id))))));
        // V8: shop purchases revert until the treasury (the Safe in production) is set.
        g.setTreasury(makeAddr("safe"));
        return g;
    }

    /// One game worth exactly `xpAmount` base XP (no combo); tile 128 pays no milestone reward.
    function _earn(address p, uint256 xpAmount) internal {
        _game(p, xpAmount * 10, 128, 0);
    }

    function _game(address p, uint256 score, uint32 tile, uint256 combo) internal {
        vm.prank(p);
        game.startSession(SEED_HASH);
        vm.prank(p);
        game.submitScore(score, tile, 100, SEED, combo);
    }

    function _convert(address p, uint256 amount) internal {
        vm.prank(p);
        game.convertXp(amount);
    }

    function _weeks(uint256 w) internal pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = w;
    }
}

contract Game2048XpConversionTest is ConversionBase {
    address alice = makeAddr("alice");
    address bob   = makeAddr("bob");
    address carol = makeAddr("carol"); // a connected account of alice's
    address dave  = makeAddr("dave");  // never verified

    event XpConverted(address indexed player, uint256 indexed week, uint256 xp, address indexed root);
    event ConversionWeekClosed(uint256 indexed week, uint256 totalXp, uint256 rate, uint256 returned);
    event ConversionClaimed(address indexed player, uint256 indexed week, uint256 xp, uint256 amount);
    event ConversionParamsSet(uint256 weeklyPool, uint256 maxRatePerXp, uint256 minConversionXp, uint256 weeklyCapXp);
    event RewardPaid(address indexed player, uint32 milestone, uint256 amount);

    function setUp() public {
        token = new MockERC20();
        id = new MockIdentity();
        game = _deployGame(address(token));
        token.mint(address(this), TREASURY);
        token.approve(address(game), type(uint256).max);
        game.fundTreasury(TREASURY);
        id.whitelist(alice);
        id.whitelist(bob);
        id.connect(carol, alice);
        vm.warp(MONDAY + 1 hours);
        game.setConversionParams(POOL, CEIL, MIN, CAP);
    }

    // ─── Off by default, and the upgrade marker ──────────────────────────────

    function test_OffUntilTheSafeSetsParameters() public {
        Game2048 fresh = _deployGame(address(token));
        assertEq(fresh.IMPLEMENTATION_VERSION(), 9);
        (uint256 pool, uint256 ceil, uint256 minXp, uint256 capXp) = fresh.conversionParams();
        assertEq(pool, 0);
        assertEq(capXp, 0);
        assertEq(ceil, 0);
        assertEq(minXp, 0);
        vm.prank(alice);
        vm.expectRevert(Game2048.ConversionOff.selector);
        fresh.convertXp(1_000);
    }

    // ─── Spendable XP ─────────────────────────────────────────────────────────

    function test_EachGameCreditsSpendableXpAndLifetimeXpAlike() public {
        vm.prank(alice);
        game.startSession(SEED_HASH);
        vm.prank(alice);
        game.submitScore(12_340, 128, 100, SEED, 0);
        assertEq(game.xp(alice), 1_234);
        assertEq(game.spendableXp(alice), 1_234);
    }

    function test_ComboCountsTowardSpendableXp() public {
        _game(alice, 10_000, 128, 5); // 1,000 × 5
        assertEq(game.xp(alice), 5_000);
        assertEq(game.spendableXp(alice), 5_000);
    }

    function test_BoostedXpRaisesLifetimeXpOnly() public {
        token.mint(alice, 1_000e18);
        vm.startPrank(alice);
        token.approve(address(game), type(uint256).max);
        game.buyXpBoost(5);
        vm.stopPrank();
        _game(alice, 10_000, 128, 5); // base 1,000, combo ×5 = 5,000, boost ×5 = 25,000
        assertEq(game.xp(alice), 25_000, "lifetime XP includes the boost");
        assertEq(game.spendableXp(alice), 5_000, "spendable XP is the XP before the boost");
    }

    function test_UnverifiedPlayersAccrueSpendableXpButCannotConvert() public {
        _earn(dave, 5_000);
        assertEq(game.spendableXp(dave), 5_000);
        vm.prank(dave);
        vm.expectRevert(Game2048.NotVerifiedHuman.selector);
        game.convertXp(1_000);
    }

    function test_ZeroXpGameCreditsNothing() public {
        _game(alice, 9, 2, 0); // score 9 → 0 XP
        assertEq(game.spendableXp(alice), 0);
    }

    // ─── Converting ───────────────────────────────────────────────────────────

    function test_ConvertMovesXpIntoTheWeekAndOpensThePool() public {
        _earn(alice, 20_000);
        uint256 lifetime = game.xp(alice);
        vm.expectEmit(true, true, true, true, address(game));
        emit XpConverted(alice, WEEK, 12_000, alice);
        _convert(alice, 12_000);
        assertEq(game.spendableXp(alice), 8_000);
        assertEq(game.xp(alice), lifetime, "lifetime XP is unchanged");
        assertEq(game.convertedXp(WEEK, alice), 12_000);
        assertEq(game.personConvertedXp(WEEK, alice), 12_000);
        (uint256 pool, uint256 totalXp, uint256 ceiling, uint256 rate, bool closed) = game.conversionWeeks(WEEK);
        assertEq(pool, POOL);
        assertEq(totalXp, 12_000);
        assertEq(ceiling, CEIL);
        assertEq(rate, 0);
        assertFalse(closed);
        assertEq(game.conversionReserved(), POOL);
        assertEq(_freeOf(game), TREASURY - POOL);
    }

    function test_SecondConversionDoesNotReserveAgain() public {
        _earn(alice, 20_000);
        _earn(bob, 20_000);
        _convert(alice, 5_000);
        _convert(bob, 5_000);
        _convert(alice, 5_000);
        assertEq(game.conversionReserved(), POOL);
        (, uint256 totalXp,,,) = game.conversionWeeks(WEEK);
        assertEq(totalXp, 15_000);
    }

    function test_RejectsZeroAndBelowMinimum() public {
        _earn(alice, 5_000);
        vm.startPrank(alice);
        vm.expectRevert(Game2048.BelowMinimum.selector);
        game.convertXp(0);
        vm.expectRevert(Game2048.BelowMinimum.selector);
        game.convertXp(MIN - 1);
        game.convertXp(MIN);
        vm.stopPrank();
    }

    function test_RejectsMoreThanSpendable() public {
        _earn(alice, 1_500);
        vm.prank(alice);
        vm.expectRevert(Game2048.NotEnoughSpendableXp.selector);
        game.convertXp(1_501);
    }

    function test_WeeklyCapPerPerson() public {
        _earn(alice, 80_000);
        _convert(alice, 30_000);
        vm.prank(alice);
        vm.expectRevert(Game2048.AboveWeeklyCap.selector);
        game.convertXp(20_001);
        _convert(alice, 20_000); // exactly the cap
        assertEq(game.personConvertedXp(WEEK, alice), CAP);
    }

    function test_CapIsSharedByConnectedWalletsOfOnePerson() public {
        _earn(alice, 40_000);
        _earn(carol, 40_000);
        _convert(alice, 40_000);
        vm.prank(carol);
        vm.expectRevert(Game2048.AboveWeeklyCap.selector);
        game.convertXp(10_001);
        vm.expectEmit(true, true, true, true, address(game));
        emit XpConverted(carol, WEEK, 10_000, alice);
        _convert(carol, 10_000);
        assertEq(game.personConvertedXp(WEEK, alice), CAP, "one cap for the person");
        assertEq(game.convertedXp(WEEK, carol), 10_000, "carol's share is carol's");
    }

    function test_CapResetsEachWeek() public {
        _earn(alice, 100_000);
        _convert(alice, CAP);
        vm.warp(MONDAY + 1 weeks);
        _convert(alice, CAP);
        assertEq(game.personConvertedXp(WEEK + 1, alice), CAP);
    }

    function test_PoolNotOpenedWithoutEnoughFreeG() public {
        game.withdrawTreasury(TREASURY - POOL + 1); // free G$ is now 1 wei short of a pool
        _earn(alice, 5_000);
        vm.prank(alice);
        vm.expectRevert(Game2048.PoolNotFunded.selector);
        game.convertXp(1_000);
        assertEq(game.conversionReserved(), 0);
        assertEq(game.spendableXp(alice), 5_000, "nothing taken");
    }

    function test_PoolZeroStopsNewWeeksButNotAnOpenOne() public {
        _earn(alice, 10_000);
        _convert(alice, 1_000);
        game.setConversionParams(0, CEIL, MIN, CAP);
        _convert(alice, 1_000); // the open week keeps its pool
        vm.warp(MONDAY + 1 weeks);
        vm.prank(alice);
        vm.expectRevert(Game2048.ConversionOff.selector);
        game.convertXp(1_000);
    }

    function test_CapZeroStopsConversionsAtOnceButClaimsStillPay() public {
        _earn(alice, 10_000);
        _convert(alice, 5_000);
        game.setConversionParams(POOL, CEIL, MIN, 0);
        vm.prank(alice);
        vm.expectRevert(Game2048.ConversionOff.selector);
        game.convertXp(1_000);
        vm.warp(MONDAY + 1 weeks);
        vm.prank(alice);
        game.claimConversion(_weeks(WEEK));
        assertEq(token.balanceOf(alice), 5_000 * CEIL);
    }

    // ─── Closing a week ───────────────────────────────────────────────────────

    function test_CannotCloseBeforeTheWeekEnds() public {
        _earn(alice, 5_000);
        _convert(alice, 5_000);
        vm.warp(MONDAY + 1 weeks - 1); // Sunday 23:59:59 UTC
        assertEq(_currentWeek(), WEEK);
        vm.expectRevert(Game2048.WeekNotOver.selector);
        game.closeWeek(WEEK);
        vm.warp(MONDAY + 1 weeks); // Monday 00:00:00 UTC
        assertEq(_currentWeek(), WEEK + 1);
        game.closeWeek(WEEK);
    }

    function test_CeilingBindsInAQuietWeekAndTheRestReturns() public {
        _earn(alice, 5_000);
        _convert(alice, 5_000); // 10,000 G$ / 5,000 XP = 2 G$/XP > 0.04 ceiling
        vm.warp(MONDAY + 1 weeks);
        uint256 owed = 5_000 * CEIL; // 200 G$
        vm.expectEmit(true, false, false, true, address(game));
        emit ConversionWeekClosed(WEEK, 5_000, CEIL, POOL - owed);
        game.closeWeek(WEEK);
        assertEq(game.conversionReserved(), owed);
        assertEq(_rate(WEEK), CEIL);
        assertEq(_freeOf(game), TREASURY - owed);
    }

    function test_PoolSharedProRataInABusyWeek() public {
        // Six people at the 50,000 cap: 300,000 XP × 0.04 = 12,000 G$ > the 10,000 pool, so the pool decides.
        address[6] memory people = [alice, bob, makeAddr("eve"), makeAddr("fay"), makeAddr("gus"), makeAddr("hal")];
        for (uint256 i = 0; i < people.length; i++) {
            id.whitelist(people[i]);
            _earn(people[i], CAP);
            _convert(people[i], CAP);
        }
        vm.warp(MONDAY + 1 weeks);
        uint256 rate = POOL / 300_000; // 0.0333… G$ per XP, below the ceiling
        assertLt(rate, CEIL);
        uint256 dust = POOL - rate * 300_000;
        vm.expectEmit(true, false, false, true, address(game));
        emit ConversionWeekClosed(WEEK, 300_000, rate, dust);
        game.closeWeek(WEEK);
        for (uint256 i = 0; i < people.length; i++) {
            vm.prank(people[i]);
            game.claimConversion(_weeks(WEEK));
            assertEq(token.balanceOf(people[i]), CAP * rate, "equal XP, equal share");
        }
        assertEq(game.conversionReserved(), 0);
        assertLt(dust, 300_000, "only rounding dust (under 1 wei per XP) returns");
    }

    function test_CloseTwiceOrUnopenedReverts() public {
        vm.warp(MONDAY + 1 weeks);
        vm.expectRevert(Game2048.WeekNotOpen.selector);
        game.closeWeek(WEEK);
        vm.warp(MONDAY + 1 hours);
        _earn(alice, 5_000);
        _convert(alice, 5_000);
        vm.warp(MONDAY + 1 weeks);
        game.closeWeek(WEEK);
        vm.expectRevert(Game2048.WeekAlreadyClosed.selector);
        game.closeWeek(WEEK);
    }

    // ─── Claiming ─────────────────────────────────────────────────────────────

    function test_ClaimPaysTheConverterOnceAndClosesTheWeek() public {
        _earn(alice, 5_000);
        _convert(alice, 5_000);
        vm.warp(MONDAY + 1 weeks + 5 hours);
        uint256 amount = 5_000 * CEIL;
        vm.expectEmit(true, true, false, true, address(game));
        emit ConversionClaimed(alice, WEEK, 5_000, amount);
        vm.prank(alice);
        game.claimConversion(_weeks(WEEK));
        assertEq(token.balanceOf(alice), amount);
        assertEq(game.convertedXp(WEEK, alice), 0);
        assertEq(game.conversionReserved(), 0);
        (,,,, bool closed) = game.conversionWeeks(WEEK);
        assertTrue(closed);
        vm.prank(alice);
        vm.expectRevert(Game2048.NothingToClaim.selector);
        game.claimConversion(_weeks(WEEK));
    }

    function test_CannotClaimTheCurrentWeek() public {
        _earn(alice, 5_000);
        _convert(alice, 5_000);
        vm.prank(alice);
        vm.expectRevert(Game2048.WeekNotOver.selector);
        game.claimConversion(_weeks(WEEK));
    }

    function test_ClaimSeveralWeeksInOneTransaction() public {
        _earn(alice, 100_000);
        _convert(alice, 10_000);
        vm.warp(MONDAY + 1 weeks + 1);
        _convert(alice, 20_000);
        vm.warp(MONDAY + 2 weeks + 1);
        uint256[] memory w = new uint256[](3);
        w[0] = WEEK;
        w[1] = WEEK + 1;
        w[2] = WEEK; // a duplicate is harmless
        assertEq(_claimable(alice, w), (10_000 + 20_000 + 10_000) * CEIL, "claimable counts each listed entry");
        vm.prank(alice);
        game.claimConversion(w);
        assertEq(token.balanceOf(alice), 30_000 * CEIL);
        assertEq(game.conversionReserved(), 0);
    }

    function test_ClaimWorksAfterVerificationLapses() public {
        _earn(alice, 5_000);
        _convert(alice, 5_000);
        id.blacklist(alice);
        vm.warp(MONDAY + 1 weeks);
        vm.prank(alice);
        game.claimConversion(_weeks(WEEK));
        assertEq(token.balanceOf(alice), 5_000 * CEIL);
    }

    function test_ConnectedAccountIsPaidItsOwnShare() public {
        _earn(carol, 5_000);
        _convert(carol, 5_000);
        vm.warp(MONDAY + 1 weeks);
        vm.prank(alice);
        vm.expectRevert(Game2048.NothingToClaim.selector);
        game.claimConversion(_weeks(WEEK));
        vm.prank(carol);
        game.claimConversion(_weeks(WEEK));
        assertEq(token.balanceOf(carol), 5_000 * CEIL);
    }

    // ─── Treasury: reserved G$ belongs to converters ─────────────────────────

    function test_MilestoneRewardsNeverSpendReservedG() public {
        // Treasury = exactly one pool, all reserved.
        game.withdrawTreasury(TREASURY - POOL);
        _earn(alice, 5_000);
        _convert(alice, 5_000);
        assertEq(_freeOf(game), 0);
        // A 2048 tile would pay 160 G$ of milestones, but no G$ is free: the reward waits.
        _game(bob, 30_000, 2048, 0);
        assertEq(token.balanceOf(bob), 0);
        assertEq(game.claimedMilestones(bob), 0, "milestones stay unclaimed, not lost");
        // After the week closes, the unused pool is free again and the next game pays the rewards.
        vm.warp(MONDAY + 1 weeks);
        game.closeWeek(WEEK);
        _game(bob, 30_000, 2048, 0);
        assertEq(token.balanceOf(bob), 160e18);
        vm.prank(alice);
        game.claimConversion(_weeks(WEEK));
        assertEq(token.balanceOf(alice), 5_000 * CEIL);
    }

    function test_WithdrawalLimitedToFreeG() public {
        _earn(alice, 5_000);
        _convert(alice, 5_000);
        uint256 free = _freeOf(game);
        vm.expectRevert(Game2048.AmountAboveFreeTreasury.selector);
        game.withdrawTreasury(free + 1);
        game.withdrawTreasury(free);
        assertEq(token.balanceOf(address(game)), POOL);
    }

    function test_TokenSwitchRefusedWhileG$IsReserved() public {
        _earn(alice, 5_000);
        _convert(alice, 5_000);
        MockERC20 other = new MockERC20();
        vm.expectRevert(Game2048.ConversionFundsReserved.selector);
        game.setTokens(address(other), address(id));
        game.setTokens(address(token), address(id)); // same token: allowed
    }

    // ─── Owner settings ───────────────────────────────────────────────────────

    function test_ParamsOwnerOnlyWithEventAndLimits() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        game.setConversionParams(POOL, CEIL, MIN, CAP);

        vm.expectEmit(false, false, false, true, address(game));
        emit ConversionParamsSet(POOL, CEIL, MIN, CAP);
        game.setConversionParams(POOL, CEIL, MIN, CAP);

        vm.expectRevert(Game2048.ParamAboveLimit.selector);
        game.setConversionParams(1_000_000e18 + 1, CEIL, MIN, CAP);
        vm.expectRevert(Game2048.ParamAboveLimit.selector);
        game.setConversionParams(POOL, 1e18 + 1, MIN, CAP);
        vm.expectRevert(Game2048.ParamAboveLimit.selector);
        game.setConversionParams(POOL, CEIL, MIN, 10_000_001);
        vm.expectRevert(Game2048.InvalidConversionParams.selector);
        game.setConversionParams(POOL, 0, MIN, CAP);
        vm.expectRevert(Game2048.InvalidConversionParams.selector);
        game.setConversionParams(POOL, CEIL, 0, CAP);
        vm.expectRevert(Game2048.InvalidConversionParams.selector);
        game.setConversionParams(POOL, CEIL, CAP + 1, CAP);
        game.setConversionParams(1_000_000e18, 1e18, 1, 10_000_000); // the limits themselves are allowed
    }

    function test_PoolAndCeilingChangesWaitForTheNextWeek() public {
        _earn(alice, 100_000);
        _convert(alice, 5_000);
        game.setConversionParams(20_000e18, 1e17, MIN, CAP);
        _convert(alice, 5_000);
        (uint256 pool,, uint256 ceiling,,) = game.conversionWeeks(WEEK);
        assertEq(pool, POOL, "this week keeps its pool");
        assertEq(ceiling, CEIL, "and its ceiling");
        vm.warp(MONDAY + 1 weeks);
        _convert(alice, 5_000);
        (pool,, ceiling,,) = game.conversionWeeks(WEEK + 1);
        assertEq(pool, 20_000e18);
        assertEq(ceiling, 1e17);
        assertEq(game.conversionReserved(), POOL + 20_000e18);
    }

    function test_MinimumAndCapChangesApplyAtOnce() public {
        _earn(alice, 100_000);
        _convert(alice, 10_000);
        game.setConversionParams(POOL, CEIL, 2_000, 12_000);
        vm.startPrank(alice);
        vm.expectRevert(Game2048.BelowMinimum.selector);
        game.convertXp(1_999);
        vm.expectRevert(Game2048.AboveWeeklyCap.selector);
        game.convertXp(2_001);
        game.convertXp(2_000);
        vm.stopPrank();
    }

    // ─── consumeUndo: the player's own credits only ──────────────────────────

    function test_ConsumeUndoOnlyByThePlayer() public {
        token.mint(alice, 1_000e18);
        vm.startPrank(alice);
        token.approve(address(game), type(uint256).max);
        game.buyUndoMove(2);
        vm.stopPrank();

        vm.prank(bob);
        vm.expectRevert(Game2048.NotPlayer.selector);
        game.consumeUndo(alice);
        assertEq(game.undoCredits(alice), 2, "nobody else can burn alice's paid credits");

        vm.prank(alice);
        game.consumeUndo(alice);
        assertEq(game.undoCredits(alice), 1);
    }

    function test_ConsumeUndoChecksTheCallerBeforeTheBalance() public {
        vm.prank(bob);
        vm.expectRevert(Game2048.NotPlayer.selector);
        game.consumeUndo(alice); // alice has 0 credits: still NotPlayer, so nothing about her is revealed
        vm.prank(alice);
        vm.expectRevert(Game2048.InsufficientUndoCredits.selector);
        game.consumeUndo(alice);
    }

    // ─── Views ────────────────────────────────────────────────────────────────

    function test_WeeksStartMondayMidnightUtc() public {
        assertEq(_currentWeek(), WEEK);
        assertEq(_weekStart(WEEK), MONDAY);
        vm.warp(MONDAY - 1);
        assertEq(_currentWeek(), WEEK - 1);
        assertEq(_weekStart(WEEK - 1), MONDAY - 1 weeks);
    }

    function test_WeekRateEstimateWhileOpen() public {
        assertEq(_rate(WEEK), 0, "not opened");
        _earn(alice, 100_000);
        _earn(bob, 100_000);
        _convert(alice, 1_000);
        assertEq(_rate(WEEK), CEIL, "capped by the ceiling");
        _convert(alice, 49_000);
        _convert(bob, 50_000);
        // 100,000 XP @ 0.04 = 4,000 G$ < pool: still the ceiling.
        assertEq(_rate(WEEK), CEIL);
    }

    // ─── V8 daily reward claims are reserve-aware (V9) ──────────────────────

    /// A daily reward is earned at submit and paid by claimDailyRewards. Once a pool is reserved, that claim
    /// may only use free G$: it reverts while the free balance is gone, and pays once free G$ is back.
    function test_DailyRewardClaimCannotSpendReservedGoodDollars() public {
        game.setDailyRewardConfig(true, 10e18, 1, 5, 1000e18, 0);
        _earn(alice, 4_000); // a qualifying game of 4,000 XP: earns one daily reward for today
        _convert(alice, 3_000);      // opens this week's pool and reserves it
        assertEq(game.conversionReserved(), POOL);
        game.withdrawTreasury(_freeOf(game));
        assertEq(_freeOf(game), 0);

        vm.warp(block.timestamp + 1 days); // the next UTC day, inside the claim window
        vm.prank(alice);
        vm.expectRevert(Game2048.PoolBalanceLow.selector);
        game.claimDailyRewards();

        game.fundTreasury(10e18); // free G$ is back: the reward is claimable
        uint256 before_ = token.balanceOf(alice);
        vm.prank(alice);
        game.claimDailyRewards();
        assertEq(token.balanceOf(alice) - before_, 10e18);
        assertEq(game.conversionReserved(), POOL, "the reserved pool is untouched");
    }

    // ─── Storage: the conversion state is appended at slots 68–76 (V8 ends at slot 67) ────────────

    function test_StorageSlots() public {
        _earn(alice, 7_000);
        _convert(alice, 3_000);
        bytes32 a = bytes32(uint256(uint160(alice)));
        assertEq(uint256(vm.load(address(game), keccak256(abi.encode(a, uint256(37))))), 7_000, "xp still at slot 37");
        assertEq(uint256(vm.load(address(game), keccak256(abi.encode(a, uint256(68))))), 4_000, "spendableXp at 68");
        assertEq(uint256(vm.load(address(game), bytes32(uint256(69)))), POOL, "weeklyPool at 69");
        assertEq(uint256(vm.load(address(game), bytes32(uint256(70)))), CEIL, "maxRatePerXp at 70");
        assertEq(uint256(vm.load(address(game), bytes32(uint256(71)))), MIN, "minConversionXp at 71");
        assertEq(uint256(vm.load(address(game), bytes32(uint256(72)))), CAP, "weeklyCapXp at 72");
        assertEq(uint256(vm.load(address(game), bytes32(uint256(73)))), POOL, "conversionReserved at 73");
        bytes32 weekSlot = keccak256(abi.encode(WEEK, uint256(74)));
        assertEq(uint256(vm.load(address(game), weekSlot)), POOL, "conversionWeeks[w].pool at 74");
        assertEq(uint256(vm.load(address(game), bytes32(uint256(weekSlot) + 1))), 3_000, "conversionWeeks[w].totalXp");
        bytes32 inner75 = keccak256(abi.encode(WEEK, uint256(75)));
        assertEq(uint256(vm.load(address(game), keccak256(abi.encode(a, inner75)))), 3_000, "convertedXp at 75");
        bytes32 inner76 = keccak256(abi.encode(WEEK, uint256(76)));
        assertEq(uint256(vm.load(address(game), keccak256(abi.encode(a, inner76)))), 3_000, "personConvertedXp at 76");
    }
}

/// A G$ stand-in that calls back into the game while transferring, like an ERC-777 hook on a SuperToken.
contract ReenteringToken is MockERC20 {
    Game2048 public target;
    bytes public payload;

    function arm(Game2048 t, bytes calldata p) external {
        target = t;
        payload = p;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        bool ok = super.transfer(to, amount);
        if (address(target) != address(0) && msg.sender == address(target)) {
            Game2048 t = target;
            target = Game2048(address(0));
            (bool success, bytes memory ret) = address(t).call(payload);
            if (!success) assembly { revert(add(ret, 32), mload(ret)) }
        }
        return ok;
    }
}

contract Game2048XpConversionReentrancyTest is ConversionBase {
    address alice = makeAddr("alice");
    ReenteringToken rtoken;

    function setUp() public {
        id = new MockIdentity();
        rtoken = new ReenteringToken();
        token = rtoken;
        game = _deployGame(address(rtoken));
        rtoken.mint(address(this), TREASURY);
        rtoken.approve(address(game), type(uint256).max);
        game.fundTreasury(TREASURY);
        id.whitelist(alice);
        vm.warp(MONDAY + 1 hours);
        game.setConversionParams(POOL, CEIL, MIN, CAP);
        _earn(alice, 20_000);
        _convert(alice, 5_000);
        vm.warp(MONDAY + 1 weeks + 1);
    }

    function test_ClaimCannotBeReentered() public {
        rtoken.arm(game, abi.encodeCall(Game2048.claimConversion, (_weeks(WEEK))));
        vm.prank(alice);
        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        game.claimConversion(_weeks(WEEK));
    }

    function test_ConvertCannotBeEnteredFromAClaim() public {
        rtoken.arm(game, abi.encodeCall(Game2048.convertXp, (1_000)));
        vm.prank(alice);
        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        game.claimConversion(_weeks(WEEK));
    }

    function test_UnarmedClaimPays() public {
        vm.prank(alice);
        game.claimConversion(_weeks(WEEK));
        assertEq(rtoken.balanceOf(alice), 5_000 * CEIL);
    }
}

/// Random sequences of games, boosts, conversions, closes, claims, rewards, withdrawals, funding, parameter
/// changes and time, by verified players, a connected account and an unverified player.
contract ConversionHandler is Test {
    Game2048 public game;
    MockERC20 public token;
    MockIdentity public id;
    address public owner;
    address[] public actors;
    bytes32 constant SEED = bytes32(uint256(0xdeadbeef));
    bytes32 constant SEED_HASH = keccak256(abi.encodePacked(SEED));

    mapping(address => uint256) public credited;   // spendable XP credited, mirrored by the test model
    mapping(address => uint256) public converted;  // XP converted
    mapping(address => uint256) public lastXp;
    mapping(uint256 => uint256) public paidOut;    // week => G$ claimed
    mapping(uint256 => bool) public seenWeek;
    uint256[] public weeksOpened;
    uint256 public maxCapEverSet;
    bool public xpDecreased;
    bool public unverifiedConverted;
    uint256 public calls;

    constructor(Game2048 g, MockERC20 t, MockIdentity i, address o, address[] memory a) {
        game = g;
        token = t;
        id = i;
        owner = o;
        actors = a;
        (, , , maxCapEverSet) = g.conversionParams();
        for (uint256 k = 0; k < a.length; k++) {
            t.mint(a[k], 1_000_000e18);
            vm.prank(a[k]);
            t.approve(address(g), type(uint256).max);
        }
    }

    function actorCount() external view returns (uint256) { return actors.length; }
    function weeksOpenedCount() external view returns (uint256) { return weeksOpened.length; }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    function _afterAction() internal {
        calls++;
        for (uint256 k = 0; k < actors.length; k++) {
            uint256 x = game.xp(actors[k]);
            if (x < lastXp[actors[k]]) xpDecreased = true;
            lastXp[actors[k]] = x;
        }
    }

    function play(uint256 who, uint256 score, uint8 tileSeed, bool combo, bool boost) external {
        address p = _actor(who);
        score = bound(score, 0, 600_000);
        uint32 tile = uint32(128) << (tileSeed % 5); // 128 … 2048: exercises milestone rewards
        if (boost) {
            vm.prank(p);
            game.buyXpBoost(tileSeed % 2 == 0 ? 2 : 5);
        }
        uint256 before = game.spendableXp(p);
        vm.prank(p);
        game.startSession(SEED_HASH);
        vm.prank(p);
        game.submitScore(score, tile, 100, SEED, combo ? 5 : 0);
        credited[p] += game.spendableXp(p) - before;
        _afterAction();
    }

    function convert(uint256 who, uint256 amount) external {
        address p = _actor(who);
        uint256 spendable = game.spendableXp(p);
        if (spendable == 0) return;
        amount = bound(amount, 1, spendable);
        uint256 week = (block.timestamp + 3 days) / 1 weeks;
        vm.prank(p);
        game.convertXp(amount);
        converted[p] += amount;
        if (id.getWhitelistedRoot(p) == address(0)) unverifiedConverted = true;
        if (!seenWeek[week]) {
            seenWeek[week] = true;
            weeksOpened.push(week);
        }
        _afterAction();
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1 hours, 9 days));
        _afterAction();
    }

    function close(uint256 pick) external {
        if (weeksOpened.length == 0) return;
        game.closeWeek(weeksOpened[pick % weeksOpened.length]);
        _afterAction();
    }

    function claim(uint256 who, uint256 pick) external {
        if (weeksOpened.length == 0) return;
        address p = _actor(who);
        uint256 week = weeksOpened[pick % weeksOpened.length];
        uint256 before = token.balanceOf(p);
        vm.prank(p);
        game.claimConversion(_one(week));
        paidOut[week] += token.balanceOf(p) - before;
        _afterAction();
    }

    function withdraw(uint256 amount) external {
        amount = bound(amount, 0, token.balanceOf(address(game)) - game.conversionReserved());
        vm.prank(owner);
        game.withdrawTreasury(amount);
        _afterAction();
    }

    function fund(uint256 amount) external {
        amount = bound(amount, 0, 50_000e18);
        token.mint(owner, amount);
        vm.startPrank(owner);
        token.approve(address(game), amount);
        game.fundTreasury(amount);
        vm.stopPrank();
        _afterAction();
    }

    function setParams(uint256 pool, uint256 ceiling, uint256 minXp, uint256 capXp) external {
        pool = bound(pool, 0, 60_000e18);
        ceiling = bound(ceiling, 1, 1e18);
        capXp = bound(capXp, 0, 200_000);
        minXp = bound(minXp, 1, capXp == 0 ? 10_000 : capXp);
        vm.prank(owner);
        game.setConversionParams(pool, ceiling, minXp, capXp);
        if (capXp > maxCapEverSet) maxCapEverSet = capXp;
        _afterAction();
    }

    function _one(uint256 w) internal pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = w;
    }
}

contract Game2048XpConversionInvariantTest is StdInvariant, ConversionBase {
    ConversionHandler handler;
    address[] actors;

    function setUp() public {
        token = new MockERC20();
        id = new MockIdentity();
        game = _deployGame(address(token));
        token.mint(address(this), TREASURY);
        token.approve(address(game), type(uint256).max);
        game.fundTreasury(TREASURY);
        address a = makeAddr("inv-alice");
        address b = makeAddr("inv-bob");
        address c = makeAddr("inv-carol"); // connected to alice
        address d = makeAddr("inv-dave");  // unverified
        id.whitelist(a);
        id.whitelist(b);
        id.connect(c, a);
        actors.push(a);
        actors.push(b);
        actors.push(c);
        actors.push(d);
        vm.warp(MONDAY + 1 hours);
        game.setConversionParams(POOL, CEIL, MIN, CAP);
        // This test contract is the owner (the Safe's role); the handler acts as it with vm.prank.
        handler = new ConversionHandler(game, token, id, address(this), actors);
        targetContract(address(handler));
    }

    /// 3. Reserved G$ is always in the treasury.
    function invariant_ReservedIsBacked() public view {
        assertLe(game.conversionReserved(), token.balanceOf(address(game)));
    }

    /// Reserved = pools of open weeks + unclaimed shares of closed weeks, exactly.
    function invariant_ReservedIsExactlyWhatIsOwed() public view {
        uint256 owed;
        for (uint256 i = 0; i < handler.weeksOpenedCount(); i++) {
            uint256 w = handler.weeksOpened(i);
            (uint256 pool,,, uint256 rate, bool closed) = game.conversionWeeks(w);
            if (!closed) {
                owed += pool;
            } else {
                for (uint256 k = 0; k < actors.length; k++) owed += game.convertedXp(w, actors[k]) * rate;
            }
        }
        assertEq(game.conversionReserved(), owed);
    }

    /// 1. Lifetime XP never decreases.
    function invariant_LifetimeXpNeverDecreases() public view {
        assertFalse(handler.xpDecreased());
    }

    /// 2. Spendable XP credited = spendable now + XP converted: converting creates no XP.
    function invariant_SpendableXpIsConserved() public view {
        for (uint256 k = 0; k < actors.length; k++) {
            assertEq(handler.credited(actors[k]), game.spendableXp(actors[k]) + handler.converted(actors[k]));
        }
    }

    /// 4. Each week pays at most its pool, at most its ceiling per XP.
    function invariant_WeekPaysAtMostPoolAndCeiling() public view {
        for (uint256 i = 0; i < handler.weeksOpenedCount(); i++) {
            uint256 w = handler.weeksOpened(i);
            (uint256 pool, uint256 totalXp, uint256 ceiling, uint256 rate, bool closed) = game.conversionWeeks(w);
            assertLe(handler.paidOut(w), pool);
            if (closed) {
                assertLe(rate, ceiling);
                assertLe(rate * totalXp, pool);
                uint256 unclaimed;
                for (uint256 k = 0; k < actors.length; k++) unclaimed += game.convertedXp(w, actors[k]) * rate;
                assertEq(handler.paidOut(w) + unclaimed, rate * totalXp, "claimed + unclaimed = what the week owes");
            }
        }
    }

    /// 5. One person's conversions in a week never exceed the largest cap the Safe has set.
    function invariant_PersonCapRespected() public view {
        for (uint256 i = 0; i < handler.weeksOpenedCount(); i++) {
            uint256 w = handler.weeksOpened(i);
            for (uint256 k = 0; k < actors.length; k++) assertLe(game.personConvertedXp(w, actors[k]), handler.maxCapEverSet());
            // alice and her connected account carol share one cap
            assertEq(game.personConvertedXp(w, actors[2]), 0, "carol's conversions count under alice");
        }
    }

    /// 7. Only verified people convert.
    function invariant_OnlyVerifiedConvert() public view {
        assertFalse(handler.unverifiedConverted());
        assertEq(handler.converted(actors[3]), 0);
    }
}
