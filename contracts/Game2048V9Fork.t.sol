// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import { Test } from "forge-std/Test.sol";
import { Vm } from "forge-std/Vm.sol";
import { Game2048 } from "./Game2048.sol";

interface IGDollarV9 {
    function balanceOf(address) external view returns (uint256);
}

/// The V9 upgrade (Undo consumeUndo fix + XP to G$ conversion) of the live Game2048 proxy, rehearsed on a Celo
/// mainnet fork. Nothing is broadcast: the Safe's call is simulated with vm.prank(SAFE).
///
/// Skipped unless CELO_RPC_URL is set, so the default `forge test` needs no network:
///   CELO_RPC_URL=https://forno.celo.org forge test --match-path contracts/Game2048V9Fork.t.sol -vv
///
/// Pinned to block 85,974,000 (the live proxy runs the V8 implementation, 0x7a28…0c84, from block 85,662,572).
contract Game2048V9ForkTest is Test {
    address constant PROXY    = 0xD551317265B9c4D1D453d399D8b8fa0b98D8ceB6;
    address constant SAFE     = 0x53C12c3F238F41a57282579aC659A1741375C773;
    address constant G_DOLLAR = 0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A;
    address constant UBI      = 0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1;
    bytes32 constant IMPL_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    /// The live implementation: V8, compiled from master 6e437412 (checked bytecode-equal by the storage check).
    address constant V8_IMPL = 0x7a28DA31DedC9e3590E644a34BD7935Ed7a50c84;

    /// Verified wallet (GoodDollar root = itself) that plays and converts on the fork.
    address constant PLAYER   = 0x00C8279d4B7289b386b60B516151aD54c0cb26C7; // 1234
    /// A real player with paid undo credits on the live proxy.
    address constant UNDO_OWNER = 0xcb6f72152DB12546b21ef0dD5F614Ca532531838; // Soso
    address constant STRANGER = address(0xBAD);

    bytes32 constant SEED = bytes32(uint256(0x5eed));
    bytes32 immutable SEED_HASH = keccak256(abi.encodePacked(SEED));

    Game2048 game;
    IGDollarV9 token;

    function setUp() public {
        string memory url = vm.envOr("CELO_RPC_URL", string(""));
        if (bytes(url).length == 0) vm.skip(true);
        vm.createSelectFork(url, 85_974_000);
        game = Game2048(PROXY);
        token = IGDollarV9(G_DOLLAR);
    }

    function _weekStart(uint256 week) internal pure returns (uint256) {
        return week * 1 weeks - 3 days;
    }

    function _currentWeek() internal view returns (uint256) {
        return (block.timestamp + 3 days) / 1 weeks;
    }

    /// The Safe's one call: the new implementation, no initializer (V9 needs none; conversion stays off).
    function _upgrade() internal returns (Game2048 impl) {
        impl = new Game2048(UBI);
        vm.prank(SAFE);
        game.upgradeToAndCall(address(impl), "");
    }

    function _play(address p, uint256 score, uint32 tile, uint256 combo) internal {
        vm.prank(p);
        game.startSession(SEED_HASH);
        vm.prank(p);
        game.submitScore(score, tile, 100, SEED, combo);
    }

    // ─── The live proxy ──────────────────────────────────────────────────────────

    function test_Fork_LiveProxyRunsV8() public view {
        assertEq(address(uint160(uint256(vm.load(PROXY, IMPL_SLOT)))), V8_IMPL, "live implementation is V8");
        assertEq(game.IMPLEMENTATION_VERSION(), 8);
        assertEq(game.owner(), SAFE);
    }

    // ─── Upgrade keeps every live balance ───────────────────────────────────────

    function test_Fork_UpgradeKeepsLiveState() public {
        uint256 xpBefore = game.xp(PLAYER);
        uint256 bestBefore = game.bestScore(PLAYER);
        uint256 streakBefore = game.streakCount(PLAYER);
        uint256 undoBefore = game.undoCredits(UNDO_OWNER);
        uint256 treasuryBefore = game.treasury() == address(0) ? 0 : token.balanceOf(PROXY);
        address ubiBefore = game.ubiRecipient();
        address identityBefore = address(game.identity());

        Game2048 impl = _upgrade();

        assertEq(address(uint160(uint256(vm.load(PROXY, IMPL_SLOT)))), address(impl), "live implementation is the V9 build");
        assertEq(game.IMPLEMENTATION_VERSION(), 9);
        assertEq(game.owner(), SAFE, "owner unchanged");
        assertEq(game.xp(PLAYER), xpBefore);
        assertEq(game.bestScore(PLAYER), bestBefore);
        assertEq(game.streakCount(PLAYER), streakBefore);
        assertEq(game.undoCredits(UNDO_OWNER), undoBefore);
        assertEq(address(game.identity()), identityBefore);
        assertEq(game.ubiRecipient(), ubiBefore, "the UBI recipient is the same immutable");
        assertEq(token.balanceOf(PROXY), treasuryBefore, "no G$ moved by the upgrade");
        // Conversion is off after the upgrade: nothing is spendable, no pool, no cap.
        assertEq(game.spendableXp(PLAYER), 0);
        (uint256 pool, , , uint256 capXp) = game.conversionParams();
        assertEq(pool, 0);
        assertEq(capXp, 0);
        assertEq(game.conversionReserved(), 0);
        assertEq((token.balanceOf(PROXY) - game.conversionReserved()), token.balanceOf(PROXY));
    }

    // ─── Parity: the same games give the same events and state on V8 and V9 ─────

    /// Runs the same games and returns what a player sees: XP, best score, streak, and the proxy's event topics
    /// (V9 adds no event to a game; conversion only emits when a player converts.)
    function _scenario() internal returns (uint256 xp, uint256 best, uint256 streak, bytes32[] memory topics) {
        vm.recordLogs();
        _play(PLAYER, 3_000, 256, 0);
        _play(PLAYER, 12_000, 1024, 5);      // a 5-move combo, and a milestone tile
        _play(UNDO_OWNER, 1_500, 128, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 n;
        for (uint256 i = 0; i < logs.length; i++) if (logs[i].emitter == PROXY) n++;
        topics = new bytes32[](n);
        uint256 k;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == PROXY) topics[k++] = logs[i].topics[0];
        }
        xp = game.xp(PLAYER);
        best = game.bestScore(PLAYER);
        streak = game.streakCount(PLAYER);
    }

    function test_Fork_ParityV8VsV9() public {
        uint256 snap = vm.snapshotState();
        (uint256 xp8, uint256 best8, uint256 streak8, bytes32[] memory t8) = _scenario();
        vm.revertToState(snap);

        _upgrade();
        uint256 xpStart = game.xp(PLAYER);
        (uint256 xp9, uint256 best9, uint256 streak9, bytes32[] memory t9) = _scenario();

        assertEq(xp9, xp8, "lifetime XP identical");
        assertEq(best9, best8, "best score identical");
        assertEq(streak9, streak8, "streak identical");
        assertGt(t8.length, 0, "the scenario emitted game events (so the comparison means something)");
        assertEq(t9.length, t8.length, "same number of game events");
        for (uint256 i = 0; i < t8.length; i++) assertEq(t9[i], t8[i], "same game events, in order");
        // The only new thing V9 records for a game: spendable XP, the pre-boost XP, credited to the player.
        // No boost is active, so the spendable XP gained equals the lifetime XP gained.
        assertGt(game.spendableXp(PLAYER), 0, "spendable XP is credited");
        assertEq(game.spendableXp(PLAYER), xp9 - xpStart, "spendable = lifetime gained (no boost)");
    }

    // ─── consumeUndo: the player only ───────────────────────────────────────────

    function test_Fork_ConsumeUndoOnlyByThePlayer() public {
        _upgrade();
        uint256 before_ = game.undoCredits(UNDO_OWNER);
        assertGt(before_, 0, "the fork's undo owner has credits");

        vm.prank(STRANGER);
        vm.expectRevert(Game2048.NotPlayer.selector);
        game.consumeUndo(UNDO_OWNER);

        vm.prank(UNDO_OWNER);
        game.consumeUndo(UNDO_OWNER);
        assertEq(game.undoCredits(UNDO_OWNER), before_ - 1, "one credit spent, by the player");
    }

    // ─── Conversion: a real verified player, end to end ────────────────────────

    function test_Fork_ConversionLifecycle() public {
        _upgrade();
        // The Safe sets the approved parameters (docs/design/XP_CONVERSION.md, decision 1, option B).
        vm.prank(SAFE);
        game.setConversionParams(10_000e18, 4e16, 1_000, 50_000);
        assertGe((token.balanceOf(PROXY) - game.conversionReserved()), 10_000e18, "the treasury covers the pool");

        _play(PLAYER, 5_000, 256, 0); // 500 base XP, all spendable (no boost)
        assertEq(game.spendableXp(PLAYER), 500);

        // 500 is below the 1,000 minimum; play enough to reach a convertible amount.
        _play(PLAYER, 10_000, 512, 0); // +1,000 XP
        uint256 spendable = game.spendableXp(PLAYER);
        assertGe(spendable, 1_000);
        uint256 convert = 1_000;
        vm.prank(PLAYER);
        game.convertXp(convert);
        uint256 week = _currentWeek();
        assertEq(game.conversionReserved(), 10_000e18, "the whole pool is reserved when the week opens");
        assertEq(game.spendableXp(PLAYER), spendable - convert);

        // Next Monday 00:00 UTC, then the claim.
        vm.warp(_weekStart(week + 1));
        uint256[] memory claimWeeks = new uint256[](1);
        claimWeeks[0] = week;
        uint256 balBefore = token.balanceOf(PLAYER);
        vm.prank(PLAYER);
        game.claimConversion(claimWeeks);

        // rate = min(pool / totalXp, ceiling) = min(10,000 / 1,000, 0.04) = 0.04 G$ per XP
        assertEq(token.balanceOf(PLAYER) - balBefore, convert * 4e16, "payout = converted XP x rate");
        assertEq(game.conversionReserved(), 0, "the week's reserve is released once paid");
    }
}
