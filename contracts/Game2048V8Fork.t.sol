// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import { Test } from "forge-std/Test.sol";
import { Game2048 } from "./Game2048.sol";

interface IGDollarV8 {
    function balanceOf(address) external view returns (uint256);
}

/// The V8 upgrade of the live Game2048 proxy (V7 -> V8), rehearsed on a Celo mainnet fork.
///
/// Skipped unless CELO_RPC_URL is set, so the default `forge test` needs no network:
///   CELO_RPC_URL=https://forno.celo.org forge test --match-path contracts/Game2048V8Fork.t.sol -vv
///
/// The Safe runs one call: upgradeToAndCall(V8 implementation, initializeV8()). No treasury withdrawal and no
/// other step. The checks prove that every existing slot below the V8 block is unchanged, and that existing
/// state (XP, best score, streak, shield inventory, pool and budget balances) reads the same after the upgrade.
contract Game2048V8ForkTest is Test {
    address constant PROXY    = 0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6;
    address constant SAFE     = 0x53C12c3F238F41a57282579aC659A1741375C773;
    address constant G_DOLLAR = 0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A;
    address constant IDENTITY = 0xC361A6E67822a0EDc17D899227dd9FC50BD62F42;
    address constant UBI      = 0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1;
    address constant DENJI    = 0x95739c851b97f0B3E501635746Ef407191B67fEC;
    bytes32 constant IMPL_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    bytes32 constant INIT_SLOT = 0xf0c57e16840df040f15088dc2f81fe391c3923bec73e23a9662efc9c229c6a00;
    /// The live V7 implementation (deployed from feat/daily-game-reward, see docs/safe-batches).
    address constant V7_IMPL = 0x368E4A8896590fCe3ad84a931Ee987d92f6EC46a;
    /// Slots 0..62 hold everything through V7 (next free slot is 63).
    uint256 constant V7_SLOTS = 63;

    Game2048 game;
    IGDollarV8 token;
    bytes32 constant SEED = bytes32(uint256(0xfeedface));
    bytes32 immutable SEED_HASH = keccak256(abi.encodePacked(SEED));

    function setUp() public {
        string memory url = vm.envOr("CELO_RPC_URL", string(""));
        if (bytes(url).length == 0) vm.skip(true);
        // Pinned to the block before the V8 upgrade (tx 0x257dcd9a…9334, block 85,662,572), so the proxy is still V7.
        // Without the pin these tests run against the live V8 proxy and assume the wrong starting state.
        vm.createSelectFork(url, 85_662_000);
        game = Game2048(PROXY);
        token = IGDollarV8(G_DOLLAR);
    }

    function _upgrade() internal {
        Game2048 impl = new Game2048(UBI);
        vm.prank(SAFE);
        game.upgradeToAndCall(address(impl), abi.encodeCall(Game2048.initializeV8, ()));
    }

    function test_Fork_LiveProxyIsV7() public view {
        assertEq(address(uint160(uint256(vm.load(PROXY, IMPL_SLOT)))), V7_IMPL, "live implementation is V7");
        assertEq(uint256(vm.load(PROXY, INIT_SLOT)), 7, "initialized to version 7");
        assertEq(game.owner(), SAFE);
        assertEq(game.IMPLEMENTATION_VERSION(), 7);
    }

    struct Snap {
        uint256 xp;
        uint256 best;
        uint256 streak;
        uint256 lastPlay;
        uint256 shields;
        uint256 budget;
        uint256 paid;
        uint256 pool;
        uint256 ubi;
        uint256 safe;
    }

    function _snap(uint256 day) internal view returns (Snap memory s) {
        s.xp = game.xp(DENJI);
        s.best = game.bestScore(DENJI);
        s.streak = game.streakCount(DENJI);
        s.lastPlay = game.lastPlayTimestamp(DENJI);
        s.shields = game.shieldCount(DENJI);
        s.budget = game.dailyBudgetSpent(day);
        s.paid = game.dailyRewardsPaid(DENJI, day);
        s.pool = token.balanceOf(PROXY);
        s.ubi = token.balanceOf(UBI);
        s.safe = token.balanceOf(SAFE);
    }

    function _assertSlotsUnchanged(bytes32[] memory before_) internal view {
        for (uint256 i; i < before_.length; i++) {
            assertEq(vm.load(PROXY, bytes32(i)), before_[i], "pre-V8 storage slot unchanged");
        }
    }

    function test_Fork_UpgradeAsSafe_PreservesStorageAndState() public {
        uint256 day = block.timestamp / 1 days;
        bytes32[] memory before_ = new bytes32[](V7_SLOTS);
        for (uint256 i; i < V7_SLOTS; i++) before_[i] = vm.load(PROXY, bytes32(i));
        Snap memory b = _snap(day);

        _upgrade();

        address impl = address(uint160(uint256(vm.load(PROXY, IMPL_SLOT))));
        assertTrue(impl != address(0) && impl != V7_IMPL, "implementation moved off V7");
        assertEq(uint256(vm.load(PROXY, INIT_SLOT)), 8, "initialized to version 8");
        assertEq(game.IMPLEMENTATION_VERSION(), 8);

        _assertSlotsUnchanged(before_);

        Snap memory a = _snap(day);
        assertEq(a.xp, b.xp, "XP");
        assertEq(a.best, b.best, "best score");
        assertEq(a.streak, b.streak, "streak");
        assertEq(a.lastPlay, b.lastPlay, "last play");
        assertEq(a.shields, b.shields, "shields");
        assertEq(a.budget, b.budget, "today's budget spent");
        assertEq(a.paid, b.paid, "legacy paid counter");
        assertEq(a.pool, b.pool, "the upgrade moves no G$ (pool)");
        assertEq(a.ubi, b.ubi, "UBI balance");
        assertEq(a.safe, b.safe, "treasury balance");
        assertEq(game.owner(), SAFE);
        assertEq(game.ubiRecipient(), UBI);
        assertEq(game.treasury(), SAFE);

        // The V8 state starts empty and the window is the default. V7 payments are settled, not re-recorded.
        assertEq(game.claimWindowDays(), 7);
        (uint256 c, uint256 amt, ) = game.claimableDailyRewards(DENJI);
        assertEq(c, 0, "no V8 earns on the live proxy at upgrade");
        assertEq(amt, 0);
        for (uint256 i; i < game.DEFAULT_CLAIM_WINDOW_DAYS(); i++) {
            uint256 d = day - i;
            assertEq(game.dailyRewardsEarned(DENJI, d), 0, "V8 earned starts empty");
            assertEq(game.dailyRewardsClaimed(DENJI, d), 0, "V8 claimed starts empty");
            assertEq(game.dailyRewardsEarnedAmount(DENJI, d), 0);
            assertEq(game.dailyRewardsClaimedAmount(DENJI, d), 0);
        }
        // The cap already used today is the V7 payments that day (nothing earned yet in V8).
        Game2048.DailyProgress memory pr = game.dailyProgress(DENJI);
        assertEq(pr.rewardsPaidToday, game.dailyRewardsPaid(DENJI, day), "cap used today = V7 paid");
        assertEq(pr.earnedToday, 0);
        assertEq(pr.claimedToday, 0);
    }

    function test_Fork_InitializerCannotRunTwice() public {
        _upgrade();
        vm.expectRevert();
        vm.prank(SAFE);
        game.initializeV8();
    }

    function test_Fork_V8_EarnThenClaim_OnTheLiveToken() public {
        _upgrade();
        address p = makeAddr("forkV8Player");
        vm.mockCall(IDENTITY, abi.encodeWithSignature("isWhitelisted(address)", p), abi.encode(true));
        uint256 poolBefore = token.balanceOf(PROXY);
        for (uint256 i; i < 7; i++) {
            vm.prank(p);
            game.startSession(SEED_HASH);
            vm.prank(p);
            game.submitScore(1000, 128, 100, SEED, 0);
        }
        assertEq(token.balanceOf(p), 0, "V8: nothing transferred at submit");
        assertEq(game.dailyRewardsEarned(p, block.timestamp / 1 days), 1);
        assertEq(token.balanceOf(PROXY), poolBefore, "the pool is untouched until claim");

        vm.prank(p);
        game.claimDailyRewards();
        assertEq(token.balanceOf(p), 25e18, "claim pays 25 G$ from the live pool");
        assertEq(token.balanceOf(PROXY), poolBefore - 25e18);
    }
}
