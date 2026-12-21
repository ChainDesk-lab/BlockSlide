// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import { Test } from "forge-std/Test.sol";
import { Game2048 } from "./Game2048.sol";
import { MockERC20 } from "./test/MockERC20.sol";
import { MockIdentity } from "./test/MockIdentity.sol";
import { ERC1967Proxy } from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";

/// A G$ token whose transfer calls back into the game once (armed), to test reentrancy and
/// that the claim is marked before the transfer. The callback's result is recorded, not bubbled.
contract ReentrantToken {
    mapping(address => uint256) public balanceOf;
    Game2048 public game;
    address public target;
    bool public armed;
    bool public reentryReverted;
    uint256 public claimableDuringTransfer;

    function setGame(Game2048 g) external { game = g; }
    function arm(address t) external { target = t; armed = true; }
    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function approve(address, uint256) external pure returns (bool) { return true; }
    function transferFrom(address, address, uint256) external pure returns (bool) { return true; }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        if (armed) {
            armed = false;
            (uint256 c, , ) = game.claimableDailyRewards(target);
            claimableDuringTransfer = c;
            try game.claimDailyRewards() {
                // reentry succeeded: the test fails below
            } catch {
                reentryReverted = true;
            }
        }
        return true;
    }
}

/// V8: daily rewards are earned at submit (budget reserved, nothing transferred) and claimed with
/// claimDailyRewards(). Covers the claim window edge, double claims, verification at claim, the pool, reentrancy.
contract Game2048ClaimV8Test is Test {
    Game2048 game;
    MockERC20 token;
    MockIdentity id;

    address alice = makeAddr("alice");
    address bob   = makeAddr("bob");
    address carol = makeAddr("carol");
    address ubi   = makeAddr("ubi");
    address treasury = makeAddr("treasury");

    bytes32 constant SEED = bytes32(uint256(0xc0ffee));
    bytes32 immutable SEED_HASH = keccak256(abi.encodePacked(SEED));
    uint256 constant DAILY = 25e18;

    event DailyRewardEarned(address indexed player, uint256 day, uint256 amount);
    event DailyRewardsClaimed(address indexed player, uint256 count, uint256 amount);
    event ClaimWindowSet(uint256 days_);

    function setUp() public {
        vm.warp(10 days);
        token = new MockERC20();
        id = new MockIdentity();
        game = _deploy(address(token), address(id));
        game.setTreasury(treasury);
        token.mint(address(game), 100_000e18);
        id.whitelist(alice);
        id.whitelist(bob);
    }

    function _deploy(address tok, address idt) internal returns (Game2048) {
        Game2048 impl = new Game2048(ubi);
        ERC1967Proxy proxy = new ERC1967Proxy(address(impl), abi.encodeCall(Game2048.initialize, (tok, idt)));
        return Game2048(address(proxy));
    }

    function _day() internal view returns (uint256) { return block.timestamp / 1 days; }

    function _submit(address p, uint256 score) internal {
        vm.prank(p);
        game.startSession(SEED_HASH);
        vm.prank(p);
        game.submitScore(score, 128, 100, SEED, 0);
    }

    /// `n` qualifying games for `p` on the current day (7 games earn one reward).
    function _games(address p, uint256 n) internal {
        for (uint256 i; i < n; i++) _submit(p, 1000);
    }

    /// Earn `rewards` rewards for `p` today (7 games each).
    function _earn(address p, uint256 rewards) internal { _games(p, 7 * rewards); }

    /// Simulates V7 payments that day: sets V7's dailyRewardsPaid[p][day] (slot 61) and today's V7 budget spent (slot 62).
    function _setV7Paid(address p, uint256 day, uint256 paid_, uint256 budgetSpent) internal {
        bytes32 inner = keccak256(abi.encode(p, uint256(61)));
        vm.store(address(game), keccak256(abi.encode(day, inner)), bytes32(paid_));
        vm.store(address(game), keccak256(abi.encode(day, uint256(62))), bytes32(budgetSpent));
    }

    /// Sets the per-player daily cap (the default is 2 in setUp; the upgrade-day tests use 4).
    function _setCap(uint256 perPlayer) internal {
        game.setDailyRewardConfig(true, DAILY, 7, perPlayer, 2_500e18, 500);
    }

    function _claim(address p) internal {
        vm.prank(p);
        game.claimDailyRewards();
    }

    // ─── Earn at submit ──────────────────────────────────────────────────────

    function test_Earn_ReservesBudget_TransfersNothing() public {
        _games(alice, 6);
        vm.prank(alice);
        game.startSession(SEED_HASH);
        vm.expectEmit(true, false, false, true, address(game));
        emit DailyRewardEarned(alice, _day(), DAILY);
        vm.prank(alice);
        game.submitScore(1000, 128, 100, SEED, 0);
        assertEq(game.dailyRewardsEarned(alice, _day()), 1);
        assertEq(game.dailyRewardsEarnedAmount(alice, _day()), DAILY);
        assertEq(game.dailyBudgetSpent(_day()), DAILY, "the budget is reserved at earn");
        assertEq(token.balanceOf(alice), 0, "nothing is transferred at submit");
    }

    function test_Earn_NeverRevertsTheScore_WhenPoolIsEmpty() public {
        game.withdrawTreasury(token.balanceOf(address(game)));
        _games(alice, 7);
        assertEq(game.dailyRewardsEarned(alice, _day()), 1, "earned with an empty pool");
        assertEq(game.bestScore(alice), 1000, "the score is recorded");
    }

    function test_Earn_BudgetExhausted_SkipsAtEarn() public {
        game.setDailyRewardConfig(true, 25e18, 7, 2, 25e18, 500); // budget for one reward a day
        _games(alice, 7);
        _games(bob, 6);
        vm.prank(bob);
        game.startSession(SEED_HASH);
        vm.prank(bob);
        game.submitScore(1000, 128, 100, SEED, 0);
        assertEq(game.dailyRewardsEarned(bob, _day()), 0, "over the budget: no earn");
    }

    // ─── Claim ───────────────────────────────────────────────────────────────

    function test_Claim_PaysEveryEarnedReward_Once() public {
        _earn(alice, 2); // the 7th and 14th games
        (uint256 c, uint256 a, uint256 expiry) = game.claimableDailyRewards(alice);
        assertEq(c, 2);
        assertEq(a, 2 * DAILY);
        assertEq(expiry, (_day() + 7) * 1 days, "expires at the start of the day after the 7-day window");

        vm.expectEmit(true, false, false, true, address(game));
        emit DailyRewardsClaimed(alice, 2, 2 * DAILY);
        _claim(alice);
        assertEq(token.balanceOf(alice), 2 * DAILY);
        assertEq(game.dailyRewardsClaimed(alice, _day()), 2);
        (c, a, ) = game.claimableDailyRewards(alice);
        assertEq(c, 0);
        assertEq(a, 0);
    }

    function test_Claim_DoubleClaimBlocked() public {
        _earn(alice, 1);
        _claim(alice);
        vm.prank(alice);
        vm.expectRevert(Game2048.NothingToClaim.selector);
        game.claimDailyRewards();
        assertEq(token.balanceOf(alice), DAILY, "paid once");
    }

    function test_Claim_NothingEarned_Reverts() public {
        vm.prank(alice);
        vm.expectRevert(Game2048.NothingToClaim.selector);
        game.claimDailyRewards();
    }

    function test_Claim_UnverifiedAtClaim_Blocked() public {
        _earn(alice, 1);
        id.blacklist(alice); // verification lapses after the earn
        vm.prank(alice);
        vm.expectRevert(Game2048.NotVerifiedHuman.selector);
        game.claimDailyRewards();
        assertEq(token.balanceOf(alice), 0);
    }

    function test_Claim_PoolBalanceLow_RevertsThenSucceedsWhenFunded() public {
        _earn(alice, 1);
        uint256 pool = token.balanceOf(address(game));
        game.withdrawTreasury(pool);
        vm.prank(alice);
        vm.expectRevert(Game2048.PoolBalanceLow.selector);
        game.claimDailyRewards();
        assertEq(game.dailyRewardsClaimed(alice, _day()), 0, "nothing marked claimed on a failed claim");

        token.mint(address(game), DAILY);
        _claim(alice);
        assertEq(token.balanceOf(alice), DAILY);
    }

    // ─── Claim window: 7-day edge and expiry ─────────────────────────────────

    function test_Window_SixDaysLater_StillClaimable() public {
        _earn(alice, 1);
        uint256 earnedDay = _day();
        vm.warp((earnedDay + 6) * 1 days + 1 hours); // day 6 of the window: the last claimable day
        (uint256 c, , ) = game.claimableDailyRewards(alice);
        assertEq(c, 1, "still claimable on the sixth day after");
        _claim(alice);
        assertEq(token.balanceOf(alice), DAILY);
    }

    function test_Window_SevenDaysLater_Expired() public {
        _earn(alice, 1);
        uint256 earnedDay = _day();
        vm.warp((earnedDay + 7) * 1 days); // the window has closed
        (uint256 c, uint256 a, ) = game.claimableDailyRewards(alice);
        assertEq(c, 0, "expired after seven days");
        assertEq(a, 0);
        vm.prank(alice);
        vm.expectRevert(Game2048.NothingToClaim.selector);
        game.claimDailyRewards();
        assertEq(token.balanceOf(alice), 0);
    }

    function test_Window_MixedDays_OnlyInWindowIsPaid() public {
        _earn(alice, 1); // day d
        uint256 d = _day();
        vm.warp((d + 5) * 1 days);
        _earn(alice, 1); // day d+5
        vm.warp((d + 7) * 1 days); // day d is expired; day d+5 is still inside the window
        (uint256 c, uint256 a, uint256 expiry) = game.claimableDailyRewards(alice);
        assertEq(c, 1);
        assertEq(a, DAILY);
        assertEq(expiry, (d + 5 + 7) * 1 days, "the oldest claimable reward's expiry");
        _claim(alice);
        assertEq(token.balanceOf(alice), DAILY, "only the in-window reward is paid");
    }

    function test_Window_OwnerCanShorten_AndBoundsHold() public {
        game.setClaimWindowDays(3);
        assertEq(game.claimWindowDays(), 3);
        vm.expectRevert(Game2048.InvalidClaimWindow.selector);
        game.setClaimWindowDays(0);
        vm.expectRevert(Game2048.InvalidClaimWindow.selector);
        game.setClaimWindowDays(31);
        game.setClaimWindowDays(30); // the bound itself is allowed
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, bob));
        game.setClaimWindowDays(5);
    }

    function test_Window_ShortenedWindowExpiresSooner() public {
        _earn(alice, 1);
        game.setClaimWindowDays(3);
        vm.warp((_day() + 3) * 1 days);
        (uint256 c, , ) = game.claimableDailyRewards(alice);
        assertEq(c, 0, "a 3-day window closes on day 3");
    }

    // ─── Reentrancy and checks-effects-interactions ──────────────────────────

    function test_Reentrancy_CallbackCannotReclaim_AndSeesNothingClaimable() public {
        ReentrantToken rt = new ReentrantToken();
        Game2048 g = _deploy(address(rt), address(id));
        rt.setGame(g);
        rt.mint(address(g), 100_000e18);
        g.setTreasury(treasury);
        // earn 1 reward for alice on g
        for (uint256 i; i < 7; i++) {
            vm.prank(alice);
            g.startSession(SEED_HASH);
            vm.prank(alice);
            g.submitScore(1000, 128, 100, SEED, 0);
        }
        rt.arm(alice);
        vm.prank(alice);
        g.claimDailyRewards();
        assertTrue(rt.reentryReverted(), "the nested claim is blocked by the reentrancy guard");
        assertEq(rt.claimableDuringTransfer(), 0, "the reward is already marked claimed during the transfer");
        assertEq(rt.balanceOf(alice), DAILY, "paid exactly once");
    }

    // ─── initializeV8 (the upgrade's reinitializer) ──────────────────────────

    function test_InitializeV8_OnlyOwner() public {
        Game2048 g = _deploy(address(token), address(id));
        g.initializeV7(treasury);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, bob));
        g.initializeV8();
    }

    function test_InitializeV8_RunsOnce_SetsWindow() public {
        Game2048 g = _deploy(address(token), address(id));
        g.initializeV7(treasury);
        g.setClaimWindowDays(4);
        vm.expectEmit(false, false, false, true, address(g));
        emit ClaimWindowSet(7);
        g.initializeV8();
        assertEq(g.claimWindowDays(), 7);
        assertEq(g.IMPLEMENTATION_VERSION(), 9);
        vm.expectRevert();
        g.initializeV8(); // reinitializer(8) already ran
    }

    function test_InitializeV8_AfterV7_Works() public {
        // A live V7 proxy is at version 7, so reinitializer(8) is the next step.
        Game2048 g = _deploy(address(token), address(id));
        g.initializeV7(treasury);
        g.initializeV8();
        assertEq(g.claimWindowDays(), 7);
    }

    // ─── dailyProgress: earned and claimed today ─────────────────────────────

    function test_DailyProgress_EarnedAndClaimedToday() public {
        _earn(alice, 2);
        Game2048.DailyProgress memory p = game.dailyProgress(alice);
        assertEq(p.earnedToday, 2);
        assertEq(p.claimedToday, 0);
        assertEq(p.rewardsPaidToday, 2, "cap used: earned today counts toward the cap");
        _claim(alice);
        p = game.dailyProgress(alice);
        assertEq(p.claimedToday, 2);
        assertEq(p.rewardsPaidToday, 2);
    }

    // ─── Upgrade day: V7 payments count toward the daily cap ─────────────────

    function test_Cap_UpgradeDay_CountsRewardsPaidUnderV7() public {
        _setCap(4);
        uint256 d = _day();
        _setV7Paid(alice, d, 2, 50e18); // two rewards paid under V7 earlier today
        _earn(alice, 4);                // 28 more qualifying games: the cap leaves room for 2
        assertEq(game.dailyRewardsEarned(alice, d), 2, "only 2 more earned that day");
        assertEq(game.dailyRewardsPaid(alice, d), 2, "V7 counter is read, not changed");
        (uint256 c, uint256 amt, ) = game.claimableDailyRewards(alice);
        assertEq(c, 2, "only the 2 V8 rewards are claimable");
        assertEq(amt, 2 * DAILY);
    }

    function test_Cap_UpgradeDay_FullCapFromV7_EarnsNothingMore() public {
        _setCap(4);
        uint256 d = _day();
        _setV7Paid(alice, d, 4, 100e18);
        _earn(alice, 2);
        assertEq(game.dailyRewardsEarned(alice, d), 0);
        (uint256 c, , ) = game.claimableDailyRewards(alice);
        assertEq(c, 0);
    }

    function test_Cap_NextDay_ResetsAndCountsOnlyThatDay() public {
        _setCap(4);
        uint256 d = _day();
        _setV7Paid(alice, d, 2, 50e18);
        _earn(alice, 4);
        vm.warp(block.timestamp + 1 days);
        _earn(alice, 4);
        assertEq(game.dailyRewardsEarned(alice, _day()), 4, "the new day gets the full cap");
        assertEq(game.dailyRewardsEarned(alice, d), 2, "yesterday keeps its own count");
    }

    function test_DailyProgress_RewardsPaidToday_IsCapUsed() public {
        _setCap(4);
        uint256 d = _day();
        _setV7Paid(alice, d, 2, 50e18);
        _earn(alice, 1);
        Game2048.DailyProgress memory p = game.dailyProgress(alice);
        assertEq(p.rewardsPaidToday, 3, "cap used = V7 paid 2 + V8 earned 1");
        assertEq(p.earnedToday, 1, "V8 earned only");
        assertEq(p.claimedToday, 0, "nothing claimed in V8 yet");
        _claim(alice);
        p = game.dailyProgress(alice);
        assertEq(p.rewardsPaidToday, 3, "claiming does not change the cap used");
        assertEq(p.claimedToday, 1);
    }

    function test_Claim_KeepsUnrelatedPlayersUntouched() public {
        _earn(alice, 1);
        _earn(bob, 1);
        _claim(alice);
        assertEq(game.dailyRewardsClaimed(bob, _day()), 0);
        (uint256 c, , ) = game.claimableDailyRewards(bob);
        assertEq(c, 1, "bob's reward is still waiting");
    }

    function test_Claim_PaysOnlyTheCaller_UnverifiedCallerRefused() public {
        // claim pays msg.sender only (no parameter to claim for someone else). Carol is not verified.
        _earn(alice, 1);
        vm.prank(carol);
        vm.expectRevert(Game2048.NotVerifiedHuman.selector);
        game.claimDailyRewards();
        assertEq(token.balanceOf(alice), 0);
    }
}
