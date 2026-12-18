// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import { Test } from "forge-std/Test.sol";
import { Game2048 } from "./Game2048.sol";

interface IGDollar {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
}

/// The V7 upgrade of the live Game2048 proxy, rehearsed on a Celo mainnet fork.
///
/// Skipped unless CELO_RPC_URL is set, so the default `forge test` needs no network:
///   CELO_RPC_URL=https://forno.celo.org forge test --match-path contracts/Game2048V7Fork.t.sol -vv
///
/// Sequence, as the Safe will run it: withdrawTreasury(100,000 G$) on the live v3 proxy, then
/// upgradeToAndCall(new implementation, initializeV7(Safe)). Then the checks below.
contract Game2048V7ForkTest is Test {
    address constant PROXY     = 0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6;
    address constant SAFE      = 0x53C12c3F238F41a57282579aC659A1741375C773;
    address constant G_DOLLAR  = 0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A;
    address constant IDENTITY  = 0xC361A6E67822a0EDc17D899227dd9FC50BD62F42;
    address constant UBI       = 0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1;
    address constant DENJI     = 0x95739c851b97f0B3E501635746Ef407191B67fEC;
    bytes32 constant IMPL_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    bytes32 constant INIT_SLOT = 0xf0c57e16840df040f15088dc2f81fe391c3923bec73e23a9662efc9c229c6a00;

    Game2048 game;
    IGDollar token;
    bytes32 constant SEED = bytes32(uint256(0xfeedface));
    bytes32 immutable SEED_HASH = keccak256(abi.encodePacked(SEED));

    function setUp() public {
        string memory url = vm.envOr("CELO_RPC_URL", string(""));
        if (bytes(url).length == 0) vm.skip(true);
        vm.createSelectFork(url);
        game = Game2048(PROXY);
        token = IGDollar(G_DOLLAR);
    }

    function _storageSnapshot() internal view returns (bytes32[54] memory s) {
        for (uint256 i; i < 54; i++) s[i] = vm.load(PROXY, bytes32(i));
    }

    function test_Fork_LiveProxyIsV3_OwnedBySafe() public view {
        assertEq(game.owner(), SAFE, "owner is the Safe");
        assertEq(game.ubiRecipient(), UBI, "live UBI recipient");
        assertEq(address(game.gDollar()), G_DOLLAR);
        assertEq(address(game.identity()), IDENTITY);
        assertEq(uint256(vm.load(PROXY, INIT_SLOT)), 1, "initializer version 1 (the upgrade's reinitializer(7) is valid)");
    }

    function test_Fork_UpgradeAsSafe_PreservesStorageAndState() public {
        bytes32[54] memory before_ = _storageSnapshot();
        uint256 denjiXp = game.xp(DENJI);
        uint256 denjiBest = game.bestScore(DENJI);
        uint256 poolBefore = token.balanceOf(PROXY);

        // Step 1: the owner withdrawal the Safe performs before the upgrade (100,000 G$ to the Safe).
        vm.prank(SAFE);
        game.withdrawTreasury(100_000e18);
        assertEq(token.balanceOf(PROXY), poolBefore - 100_000e18, "pool after the withdrawal");

        // Step 2: the upgrade, with the V7 initializer in the same call.
        Game2048 impl = new Game2048(UBI);
        vm.prank(SAFE);
        game.upgradeToAndCall(address(impl), abi.encodeCall(Game2048.initializeV7, (SAFE)));

        // The implementation and the version.
        assertEq(address(uint160(uint256(vm.load(PROXY, IMPL_SLOT)))), address(impl), "implementation");
        assertEq(uint256(vm.load(PROXY, INIT_SLOT)), 7, "initialized to version 7");
        assertEq(game.IMPLEMENTATION_VERSION(), 7);

        // Every slot below the V7 block is unchanged (mapping base slots are zero before and after).
        bytes32[54] memory after_ = _storageSnapshot();
        for (uint256 i; i < 54; i++) assertEq(after_[i], before_[i], "pre-V7 storage slot unchanged");

        // Existing state is readable through the same getters.
        assertEq(game.xp(DENJI), denjiXp);
        assertEq(game.bestScore(DENJI), denjiBest);
        assertEq(game.owner(), SAFE);
        assertEq(game.ubiRecipient(), UBI);

        // V7 state.
        assertEq(game.treasury(), SAFE);
        assertFalse(game.milestoneRewardsEnabled(), "milestones paused by the upgrade");
        assertTrue(game.dailyRewardEnabled());
        assertEq(game.dailyRewardAmount(), 25e18);
        assertEq(game.dailyGamesPerReward(), 7);
        assertEq(game.dailyRewardsPerPlayer(), 2);
        assertEq(game.dailyRewardBudget(), 2_500e18);
        assertEq(game.minScoreToCount(), 500);
    }

    function test_Fork_AfterUpgrade_InitializerCannotRunAgain() public {
        Game2048 impl = new Game2048(UBI);
        vm.prank(SAFE);
        game.upgradeToAndCall(address(impl), abi.encodeCall(Game2048.initializeV7, (SAFE)));
        vm.expectRevert();
        vm.prank(SAFE);
        game.initializeV7(SAFE);
    }

    function test_Fork_Milestones_DoNotPayAfterUpgrade() public {
        _upgrade();
        address p = makeAddr("forkMilestonePlayer");
        vm.mockCall(IDENTITY, abi.encodeWithSignature("isWhitelisted(address)", p), abi.encode(true));
        uint256 before_ = token.balanceOf(p);
        vm.prank(p);
        game.startSession(SEED_HASH);
        vm.prank(p);
        game.submitScore(1000, 2048, 100, SEED, 0);
        assertEq(token.balanceOf(p) - before_, 0, "no milestone payout with milestones paused");
        assertEq(game.claimedMilestones(p), 0);
    }

    function test_Fork_DailyReward_PaysFromTheLivePool() public {
        _upgrade();
        address p = makeAddr("forkDailyPlayer");
        vm.mockCall(IDENTITY, abi.encodeWithSignature("isWhitelisted(address)", p), abi.encode(true));
        uint256 poolBefore = token.balanceOf(PROXY);
        for (uint256 i; i < 7; i++) {
            vm.prank(p);
            game.startSession(SEED_HASH);
            vm.prank(p);
            game.submitScore(1000, 128, 100, SEED, 0);
        }
        assertEq(token.balanceOf(p), 25e18, "the 7th game pays 25 G$ from the live pool");
        assertEq(token.balanceOf(PROXY), poolBefore - 25e18);
        assertEq(game.dailyRewardsPaid(p, block.timestamp / 1 days), 1);
    }

    function test_Fork_Shop_SplitsOnTheLiveToken() public {
        _upgrade();
        address buyer = makeAddr("forkBuyer");
        // Fund the buyer from the Safe, which holds the 100,000 G$ withdrawn in _upgrade (deal() can't write
        // the live token's balance slot).
        uint256 price = game.shieldPrice(); // the live price (500 G$ at the time of writing), not the 25 G$ default
        vm.prank(SAFE);
        token.transfer(buyer, price * 2);
        vm.prank(buyer);
        token.approve(PROXY, type(uint256).max);

        uint256 ubiBefore = token.balanceOf(UBI);
        uint256 safeBefore = token.balanceOf(SAFE);
        uint256 poolBefore = token.balanceOf(PROXY);
        vm.prank(buyer);
        game.buyStreakShield();

        uint256 contribution = (price * 500) / 10_000;
        assertEq(token.balanceOf(UBI) - ubiBefore, contribution, "UBI: 5%");
        assertEq(token.balanceOf(SAFE) - safeBefore, price - contribution, "treasury (the Safe): 95%");
        assertEq(token.balanceOf(buyer), price, "buyer paid exactly the price (funded with 2x)");
        assertEq(token.balanceOf(PROXY), poolBefore, "the contract keeps none of a purchase");
        assertEq(game.shieldCount(buyer), 1);
    }

    function _upgrade() internal {
        vm.prank(SAFE);
        game.withdrawTreasury(100_000e18);
        Game2048 impl = new Game2048(UBI);
        vm.prank(SAFE);
        game.upgradeToAndCall(address(impl), abi.encodeCall(Game2048.initializeV7, (SAFE)));
    }
}
