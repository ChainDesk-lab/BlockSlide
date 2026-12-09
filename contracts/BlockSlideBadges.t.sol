// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import { Test } from "forge-std/Test.sol";
import { IERC1155Errors } from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import { IERC1155 } from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import { IERC1155MetadataURI } from "@openzeppelin/contracts/token/ERC1155/extensions/IERC1155MetadataURI.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { ERC1967Proxy } from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import { BlockSlideBadges, IGame2048Stats } from "./BlockSlideBadges.sol";
import { Game2048 } from "./Game2048.sol";
import { MockGameStats } from "./test/MockGameStats.sol";
import { MockERC20 } from "./test/MockERC20.sol";
import { MockIdentity } from "./test/MockIdentity.sol";
import { ReentrantBadgeClaimer, NonReceiverWallet, IBadgeClaim } from "./test/BadgeWallets.sol";

/// Sorted-pair Merkle tree, the construction scripts/badges/raceTree.ts uses (which sorts wallets first): leaves in the given
/// order, a lone last node is carried up unchanged. MerkleProof.verify accepts its proofs.
library TestMerkle {
    function hashPair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }

    function up(bytes32[] memory level) private pure returns (bytes32[] memory next) {
        next = new bytes32[]((level.length + 1) / 2);
        for (uint256 i = 0; i < level.length; i += 2) {
            next[i / 2] = i + 1 < level.length ? hashPair(level[i], level[i + 1]) : level[i];
        }
    }

    function root(bytes32[] memory leaves) internal pure returns (bytes32) {
        bytes32[] memory level = leaves;
        while (level.length > 1) level = up(level);
        return level[0];
    }

    function proof(bytes32[] memory leaves, uint256 index) internal pure returns (bytes32[] memory out) {
        bytes32[] memory tmp = new bytes32[](16);
        uint256 n;
        bytes32[] memory level = leaves;
        while (level.length > 1) {
            uint256 sibling = index ^ 1;
            if (sibling < level.length) tmp[n++] = level[sibling];
            level = up(level);
            index /= 2;
        }
        out = new bytes32[](n);
        for (uint256 i = 0; i < n; i++) out[i] = tmp[i];
    }
}

contract BlockSlideBadgesTest is Test {
    BlockSlideBadges badges;
    MockGameStats game;

    address constant SAFE = 0x53C12c3F238F41a57282579aC659A1741375C773;
    string constant BASE = "https://blockslide.app/badges/metadata/";
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    uint256 constant FIRST_GAME = 1;
    uint256 constant REACHED_512 = 2;
    uint256 constant REACHED_1024 = 3;
    uint256 constant FIRST_2048 = 4;
    uint256 constant STREAK_3 = 5;
    uint256 constant STREAK_7 = 6;
    uint256 constant STREAK_30 = 7;
    uint256 constant UBI_CONTRIBUTOR = 8;
    /// The badges read from the game: ids 1–7.
    uint256 constant LAST_GAME_BADGE = 7;

    event BadgeClaimed(address indexed player, uint256 indexed badgeId);
    event RaceRootSet(uint32 indexed raceId, bytes32 root);
    event UbiContributorRootSet(bytes32 root);
    event MetadataBaseSet(string base);
    event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value);

    function setUp() public {
        game = new MockGameStats();
        badges = new BlockSlideBadges(IGame2048Stats(address(game)), SAFE, BASE);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    function _claim(address player, uint256 badgeId) internal {
        vm.prank(player);
        badges.claim(badgeId);
    }

    function _setRoot(uint32 raceId, bytes32 root) internal {
        vm.prank(SAFE);
        badges.setRaceRoot(raceId, root);
    }

    /// `size` distinct wallets derived from `seed` (plain addresses with no code).
    function _members(uint256 seed, uint256 size) internal pure returns (address[] memory members) {
        members = new address[](size);
        for (uint256 i = 0; i < size; i++) {
            members[i] = address(uint160(uint256(keccak256(abi.encode(seed, i)))));
        }
    }

    function _leaves(uint32 raceId, address[] memory members) internal view returns (bytes32[] memory leaves) {
        leaves = new bytes32[](members.length);
        for (uint256 i = 0; i < members.length; i++) leaves[i] = badges.raceLeaf(raceId, members[i]);
    }

    function _ubiLeaves(address[] memory members) internal view returns (bytes32[] memory leaves) {
        leaves = new bytes32[](members.length);
        for (uint256 i = 0; i < members.length; i++) leaves[i] = badges.ubiContributorLeaf(members[i]);
    }

    function _setUbiRoot(bytes32 root) internal {
        vm.prank(SAFE);
        badges.setUbiContributorRoot(root);
    }

    function _claimUbi(address player, bytes32[] memory proof) internal {
        vm.prank(player);
        badges.claimUbiContributor(proof);
    }

    // ─── Deployment ───────────────────────────────────────────────────────────

    function test_Deploy_OwnerIsTheSafeAndGameIsSet() public view {
        assertEq(badges.owner(), SAFE);
        assertEq(address(badges.game()), address(game));
        assertEq(badges.name(), "BlockSlide Badges");
        assertEq(badges.symbol(), "BSBADGE");
        assertEq(badges.uri(1), string.concat(BASE, "1.json"));
        assertEq(badges.uri(1004), string.concat(BASE, "1004.json"));
        assertEq(badges.contractURI(), string.concat(BASE, "collection.json"));
    }

    function test_Deploy_RefusesAGameWithNoCode() public {
        vm.expectRevert(BlockSlideBadges.GameNotContract.selector);
        new BlockSlideBadges(IGame2048Stats(alice), SAFE, BASE);
    }

    function test_Deploy_RefusesAContractWithoutTheGameGetters() public {
        MockERC20 notAGame = new MockERC20();
        vm.expectRevert();
        new BlockSlideBadges(IGame2048Stats(address(notAGame)), SAFE, BASE);
    }

    function test_Deploy_RefusesZeroOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new BlockSlideBadges(IGame2048Stats(address(game)), address(0), BASE);
    }

    function test_BadgeIds() public view {
        assertEq(badges.FIRST_GAME(), FIRST_GAME);
        assertEq(badges.REACHED_512(), REACHED_512);
        assertEq(badges.REACHED_1024(), REACHED_1024);
        assertEq(badges.FIRST_2048(), FIRST_2048);
        assertEq(badges.STREAK_3(), STREAK_3);
        assertEq(badges.STREAK_7(), STREAK_7);
        assertEq(badges.STREAK_30(), STREAK_30);
        assertEq(badges.UBI_CONTRIBUTOR(), UBI_CONTRIBUTOR);
        assertEq(badges.RACE_BADGE_BASE(), 1000);
    }

    function test_SupportsErc1155Interfaces() public view {
        assertTrue(badges.supportsInterface(type(IERC1155).interfaceId));
        assertTrue(badges.supportsInterface(type(IERC1155MetadataURI).interfaceId));
        assertTrue(badges.supportsInterface(0x01ffc9a7)); // ERC-165
    }

    // ─── Eligibility (ids 1–7) ────────────────────────────────────────────────

    function test_Eligibility_ThresholdsExactly() public {
        // A wallet that never submitted a game qualifies for nothing.
        for (uint256 b = 1; b <= LAST_GAME_BADGE; b++) assertFalse(badges.isEligible(alice, b));

        game.setBestTile(alice, 2);
        assertTrue(badges.isEligible(alice, FIRST_GAME));
        assertFalse(badges.isEligible(alice, REACHED_512));
        game.setBestTile(alice, 256);
        assertFalse(badges.isEligible(alice, REACHED_512));
        game.setBestTile(alice, 512);
        assertTrue(badges.isEligible(alice, REACHED_512));
        assertFalse(badges.isEligible(alice, REACHED_1024));
        game.setBestTile(alice, 1024);
        assertTrue(badges.isEligible(alice, REACHED_1024));
        assertFalse(badges.isEligible(alice, FIRST_2048));
        game.setBestTile(alice, 2048);
        assertTrue(badges.isEligible(alice, FIRST_2048));
        game.setBestTile(alice, 4096);
        for (uint256 b = FIRST_GAME; b <= FIRST_2048; b++) assertTrue(badges.isEligible(alice, b));

        game.setStreak(alice, 2);
        assertFalse(badges.isEligible(alice, STREAK_3));
        game.setStreak(alice, 3);
        assertTrue(badges.isEligible(alice, STREAK_3));
        game.setStreak(alice, 6);
        assertFalse(badges.isEligible(alice, STREAK_7));
        game.setStreak(alice, 7);
        assertTrue(badges.isEligible(alice, STREAK_7));
        assertFalse(badges.isEligible(alice, STREAK_30));
        game.setStreak(alice, 29);
        assertFalse(badges.isEligible(alice, STREAK_30));
        game.setStreak(alice, 30);
        for (uint256 b = STREAK_3; b <= STREAK_30; b++) assertTrue(badges.isEligible(alice, b));
    }

    function testFuzz_TileBadges_EligibleExactlyFromTheirTile(address player, uint32 tile) public {
        game.setBestTile(player, tile);
        assertEq(badges.isEligible(player, FIRST_GAME), tile != 0);
        assertEq(badges.isEligible(player, REACHED_512), tile >= 512);
        assertEq(badges.isEligible(player, REACHED_1024), tile >= 1024);
        assertEq(badges.isEligible(player, FIRST_2048), tile >= 2048);
        // The tile never makes a streak badge claimable, nor the reverse.
        for (uint256 b = STREAK_3; b <= STREAK_30; b++) assertFalse(badges.isEligible(player, b));
    }

    function testFuzz_StreakBadges_EligibleExactlyFrom3And7And30(address player, uint256 streak) public {
        game.setStreak(player, streak);
        assertEq(badges.isEligible(player, STREAK_3), streak >= 3);
        assertEq(badges.isEligible(player, STREAK_7), streak >= 7);
        assertEq(badges.isEligible(player, STREAK_30), streak >= 30);
        for (uint256 b = FIRST_GAME; b <= FIRST_2048; b++) assertFalse(badges.isEligible(player, b));
    }

    /// 0, the UBI badge (8, list only) and everything above are not claimable with claim().
    function testFuzz_UnknownBadgeIds_Revert(uint256 badgeId) public {
        vm.assume(badgeId == 0 || badgeId > LAST_GAME_BADGE);
        game.setBestTile(alice, 131_072);
        game.setStreak(alice, type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.UnknownBadge.selector, badgeId));
        badges.isEligible(alice, badgeId);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.UnknownBadge.selector, badgeId));
        _claim(alice, badgeId);
    }

    function test_UbiAndRaceBadges_CannotBeClaimedFromTheGame() public {
        game.setBestTile(alice, 131_072);
        game.setStreak(alice, 1000);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.UnknownBadge.selector, UBI_CONTRIBUTOR));
        _claim(alice, UBI_CONTRIBUTOR);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.UnknownBadge.selector, 1004));
        _claim(alice, 1004);
    }

    // ─── Claims (ids 1–7) ─────────────────────────────────────────────────────

    function test_Claim_MintsOneToTheCallerAndEmits() public {
        game.setBestTile(alice, 2048);
        vm.expectEmit(true, true, true, true, address(badges));
        emit TransferSingle(alice, address(0), alice, FIRST_2048, 1);
        vm.expectEmit(true, true, false, true, address(badges));
        emit BadgeClaimed(alice, FIRST_2048);
        _claim(alice, FIRST_2048);
        assertEq(badges.balanceOf(alice, FIRST_2048), 1);
        assertTrue(badges.hasBadge(alice, FIRST_2048));
        assertFalse(badges.hasBadge(bob, FIRST_2048));
    }

    function test_Claim_NotEligibleReverts() public {
        game.setBestTile(alice, 1024);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, FIRST_2048));
        _claim(alice, FIRST_2048);
        assertEq(badges.balanceOf(alice, FIRST_2048), 0);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, FIRST_GAME));
        _claim(bob, FIRST_GAME);
    }

    function test_Claim_OnlyForTheCaller() public {
        // Bob qualifies, Alice doesn't: Alice calling can't mint Bob's badge to anyone.
        game.setStreak(bob, 7);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, STREAK_7));
        _claim(alice, STREAK_7);
        assertEq(badges.balanceOf(alice, STREAK_7), 0);
        assertEq(badges.balanceOf(bob, STREAK_7), 0);
    }

    function test_Claim_StaysAfterTheStreakResets() public {
        game.setStreak(alice, 7);
        _claim(alice, STREAK_3);
        _claim(alice, STREAK_7);
        game.setStreak(alice, 1);
        assertTrue(badges.hasBadge(alice, STREAK_3));
        assertTrue(badges.hasBadge(alice, STREAK_7));
        assertFalse(badges.isEligible(alice, STREAK_3));
    }

    /// Whatever the game says, every claim succeeds exactly when eligible, and never twice.
    function testFuzz_Claim_OncePerWalletPerBadge(address player, uint32 tile, uint256 streak) public {
        vm.assume(player.code.length == 0 && player != address(0));
        game.setBestTile(player, tile);
        game.setStreak(player, streak);
        for (uint256 id = 1; id <= LAST_GAME_BADGE; id++) {
            bool eligible = badges.isEligible(player, id);
            if (!eligible) vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, id));
            _claim(player, id);
            assertEq(badges.balanceOf(player, id), eligible ? 1 : 0);
            if (eligible) {
                vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.AlreadyClaimed.selector, id));
                _claim(player, id);
                assertEq(badges.balanceOf(player, id), 1);
            }
        }
    }

    // ─── Soulbound ────────────────────────────────────────────────────────────

    function test_Transfer_RevertsSoulbound() public {
        game.setBestTile(alice, 2048);
        _claim(alice, FIRST_2048);
        vm.prank(alice);
        vm.expectRevert(BlockSlideBadges.Soulbound.selector);
        badges.safeTransferFrom(alice, bob, FIRST_2048, 1, "");
        uint256[] memory ids = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        ids[0] = FIRST_2048;
        amounts[0] = 1;
        vm.prank(alice);
        vm.expectRevert(BlockSlideBadges.Soulbound.selector);
        badges.safeBatchTransferFrom(alice, bob, ids, amounts, "");
        assertEq(badges.balanceOf(alice, FIRST_2048), 1);
        assertEq(badges.balanceOf(bob, FIRST_2048), 0);
    }

    /// Any caller, recipient, id and amount, single or batch: the badge never moves.
    function testFuzz_TransfersNeverMoveABadge(address operator, address to, uint256 id, uint256 amount, bool batch) public {
        game.setBestTile(alice, 2);
        _claim(alice, FIRST_GAME);
        uint256[] memory ids = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        ids[0] = id;
        amounts[0] = amount;
        vm.prank(operator);
        vm.expectRevert();
        if (batch) badges.safeBatchTransferFrom(alice, to, ids, amounts, "");
        else badges.safeTransferFrom(alice, to, id, amount, "");
        assertEq(badges.balanceOf(alice, FIRST_GAME), 1);
        if (to != alice) assertEq(badges.balanceOf(to, FIRST_GAME), 0);
    }

    /// The holder sending to a real recipient hits the soulbound rule itself, for any amount (0 included).
    function testFuzz_HolderTransfer_IsSoulbound(address to, uint256 amount) public {
        vm.assume(to != address(0));
        game.setStreak(alice, 30);
        _claim(alice, STREAK_30);
        vm.prank(alice);
        vm.expectRevert(BlockSlideBadges.Soulbound.selector);
        badges.safeTransferFrom(alice, to, STREAK_30, amount, "");
    }

    function testFuzz_Approvals_AlwaysRevert(address caller, address operator, bool approved) public {
        vm.prank(caller);
        vm.expectRevert(BlockSlideBadges.Soulbound.selector);
        badges.setApprovalForAll(operator, approved);
        assertFalse(badges.isApprovedForAll(caller, operator));
    }

    // ─── Contract wallets ─────────────────────────────────────────────────────

    function test_ReentrantClaim_GetsAlreadyClaimed() public {
        ReentrantBadgeClaimer wallet = new ReentrantBadgeClaimer(IBadgeClaim(address(badges)));
        game.setBestTile(address(wallet), 2048);
        wallet.claim(FIRST_2048);
        assertTrue(wallet.reentered());
        assertEq(wallet.reentryError(), abi.encodeWithSelector(BlockSlideBadges.AlreadyClaimed.selector, FIRST_2048));
        assertEq(badges.balanceOf(address(wallet), FIRST_2048), 1);
    }

    function test_ContractWalletWithoutReceiverHook_CannotClaim() public {
        NonReceiverWallet wallet = new NonReceiverWallet();
        game.setBestTile(address(wallet), 2048);
        vm.expectRevert(abi.encodeWithSelector(IERC1155Errors.ERC1155InvalidReceiver.selector, address(wallet)));
        wallet.claim(IBadgeClaim(address(badges)), FIRST_2048);
    }

    // ─── Races ────────────────────────────────────────────────────────────────

    function test_Race_LeafIsTheStandardMerkleTreeLeaf() public view {
        assertEq(badges.raceLeaf(4, alice), keccak256(bytes.concat(keccak256(abi.encode(alice, uint32(4))))));
        assertEq(badges.raceBadgeId(4), 1004);
        assertEq(badges.raceBadgeId(type(uint32).max), 1000 + uint256(type(uint32).max));
    }

    function test_Race_IdZeroIsInvalid() public {
        vm.expectRevert(BlockSlideBadges.InvalidRaceId.selector);
        badges.raceBadgeId(0);
        vm.prank(SAFE);
        vm.expectRevert(BlockSlideBadges.InvalidRaceId.selector);
        badges.setRaceRoot(0, bytes32(uint256(1)));
        vm.expectRevert(BlockSlideBadges.InvalidRaceId.selector);
        badges.claimRace(0, new bytes32[](0));
    }

    function test_Race_ClosedUntilTheSafeSetsARoot() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.RaceClosed.selector, uint32(4)));
        badges.claimRace(4, new bytes32[](0));
    }

    function test_Race_SingleWinnerTree() public {
        bytes32 leaf = badges.raceLeaf(4, alice);
        vm.expectEmit(true, false, false, true, address(badges));
        emit RaceRootSet(4, leaf);
        _setRoot(4, leaf);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, 1004));
        badges.claimRace(4, new bytes32[](0));
        vm.expectEmit(true, true, false, true, address(badges));
        emit BadgeClaimed(alice, 1004);
        vm.prank(alice);
        badges.claimRace(4, new bytes32[](0));
        assertEq(badges.balanceOf(alice, 1004), 1);
    }

    /// Lists of 1–16 wallets: each member claims once with its own proof; its proof does nothing for
    /// an outsider, for another member, or in another race that happens to have the same root.
    function testFuzz_Race_MembersClaimOnceAndNobodyElse(uint256 seed, uint256 size, uint32 raceId, address outsider)
        public
    {
        size = bound(size, 1, 16);
        raceId = uint32(bound(raceId, 1, type(uint32).max - 1));
        address[] memory members = _members(seed, size);
        for (uint256 i = 0; i < size; i++) vm.assume(outsider != members[i]);
        bytes32[] memory leaves = _leaves(raceId, members);
        bytes32 root = TestMerkle.root(leaves);
        _setRoot(raceId, root);
        _setRoot(raceId + 1, root);
        uint256 badgeId = 1000 + uint256(raceId);

        for (uint256 i = 0; i < size; i++) {
            bytes32[] memory proof = TestMerkle.proof(leaves, i);

            vm.prank(outsider);
            vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, badgeId));
            badges.claimRace(raceId, proof);

            if (size > 1) {
                address other = members[(i + 1) % size];
                vm.prank(other);
                vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, badgeId));
                badges.claimRace(raceId, proof);
            }

            vm.prank(members[i]);
            vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, badgeId + 1));
            badges.claimRace(raceId + 1, proof);

            vm.prank(members[i]);
            badges.claimRace(raceId, proof);
            assertEq(badges.balanceOf(members[i], badgeId), 1);

            vm.prank(members[i]);
            vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.AlreadyClaimed.selector, badgeId));
            badges.claimRace(raceId, proof);
        }
        assertEq(badges.balanceOf(outsider, badgeId), 0);
    }

    /// A replaced root shuts out the dropped wallet's old proof; root 0 closes the race. Badges
    /// already claimed stay.
    function testFuzz_Race_ReplacedOrZeroedRootClosesOldProofs(uint256 seed, uint256 size) public {
        size = bound(size, 2, 16);
        address[] memory members = _members(seed, size);
        bytes32[] memory leaves = _leaves(7, members);
        _setRoot(7, TestMerkle.root(leaves));

        vm.prank(members[0]);
        badges.claimRace(7, TestMerkle.proof(leaves, 0));

        // Drop the last member.
        bytes32[] memory fewer = new bytes32[](size - 1);
        for (uint256 i = 0; i < size - 1; i++) fewer[i] = leaves[i];
        _setRoot(7, TestMerkle.root(fewer));
        vm.prank(members[size - 1]);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, 1007));
        badges.claimRace(7, TestMerkle.proof(leaves, size - 1));

        _setRoot(7, bytes32(0));
        vm.prank(members[1]);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.RaceClosed.selector, uint32(7)));
        badges.claimRace(7, TestMerkle.proof(fewer, 1));

        assertEq(badges.balanceOf(members[0], 1007), 1);
    }

    function testFuzz_Race_RandomProofsFail(address player, bytes32 root, bytes32[] memory proof) public {
        vm.assume(root != bytes32(0) && root != badges.raceLeaf(9, player));
        _setRoot(9, root);
        // A proof that happens to hash to the root would be a keccak collision.
        vm.prank(player);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, 1009));
        badges.claimRace(9, proof);
    }

    // ─── UBI contributor list (id 8) ──────────────────────────────────────────

    function test_Ubi_LeafIsTheStandardMerkleTreeLeaf() public view {
        assertEq(badges.ubiContributorLeaf(alice), keccak256(bytes.concat(keccak256(abi.encode(alice)))));
        // Never equal to a race leaf of the same wallet (32-byte vs 64-byte preimage).
        assertTrue(badges.ubiContributorLeaf(alice) != badges.raceLeaf(8, alice));
    }

    function test_Ubi_ClosedUntilTheSafeSetsARoot() public {
        vm.expectRevert(BlockSlideBadges.UbiListClosed.selector);
        _claimUbi(alice, new bytes32[](0));
    }

    function test_Ubi_SingleContributorTree() public {
        bytes32 leaf = badges.ubiContributorLeaf(alice);
        vm.expectEmit(false, false, false, true, address(badges));
        emit UbiContributorRootSet(leaf);
        _setUbiRoot(leaf);
        assertEq(badges.ubiContributorRoot(), leaf);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, UBI_CONTRIBUTOR));
        _claimUbi(bob, new bytes32[](0));
        vm.expectEmit(true, true, false, true, address(badges));
        emit BadgeClaimed(alice, UBI_CONTRIBUTOR);
        _claimUbi(alice, new bytes32[](0));
        assertEq(badges.balanceOf(alice, UBI_CONTRIBUTOR), 1);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.AlreadyClaimed.selector, UBI_CONTRIBUTOR));
        _claimUbi(alice, new bytes32[](0));
    }

    /// Lists of 1–16 wallets: each contributor claims once with its own proof, and the proof does
    /// nothing for an outsider or for another contributor.
    function testFuzz_Ubi_ContributorsClaimOnceAndNobodyElse(uint256 seed, uint256 size, address outsider) public {
        size = bound(size, 1, 16);
        address[] memory members = _members(seed, size);
        for (uint256 i = 0; i < size; i++) vm.assume(outsider != members[i]);
        bytes32[] memory leaves = _ubiLeaves(members);
        _setUbiRoot(TestMerkle.root(leaves));

        for (uint256 i = 0; i < size; i++) {
            bytes32[] memory proof = TestMerkle.proof(leaves, i);
            vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, UBI_CONTRIBUTOR));
            _claimUbi(outsider, proof);
            if (size > 1) {
                vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, UBI_CONTRIBUTOR));
                _claimUbi(members[(i + 1) % size], proof);
            }
            _claimUbi(members[i], proof);
            assertEq(badges.balanceOf(members[i], UBI_CONTRIBUTOR), 1);
            vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.AlreadyClaimed.selector, UBI_CONTRIBUTOR));
            _claimUbi(members[i], proof);
        }
        assertEq(badges.balanceOf(outsider, UBI_CONTRIBUTOR), 0);
    }

    /// A race list can't open the UBI badge and a UBI list can't open a race, even when the Safe
    /// sets the same root for both.
    function testFuzz_Ubi_AndRaceListsDontMix(uint256 seed, uint256 size, uint32 raceId) public {
        size = bound(size, 1, 16);
        raceId = uint32(bound(raceId, 1, type(uint32).max));
        address[] memory members = _members(seed, size);

        bytes32[] memory raceLeaves = _leaves(raceId, members);
        bytes32 raceTreeRoot = TestMerkle.root(raceLeaves);
        _setUbiRoot(raceTreeRoot);
        for (uint256 i = 0; i < size; i++) {
            vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, UBI_CONTRIBUTOR));
            _claimUbi(members[i], TestMerkle.proof(raceLeaves, i));
        }

        bytes32[] memory ubiLeaves = _ubiLeaves(members);
        _setRoot(raceId, TestMerkle.root(ubiLeaves));
        for (uint256 i = 0; i < size; i++) {
            vm.prank(members[i]);
            vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, 1000 + uint256(raceId)));
            badges.claimRace(raceId, TestMerkle.proof(ubiLeaves, i));
        }
    }

    /// The Safe replaces the list with a longer one as contributions come in: earlier claims stay,
    /// earlier proofs stop working, new contributors can claim. Root 0 closes claims.
    function testFuzz_Ubi_LongerListAndClose(uint256 seed, uint256 size) public {
        size = bound(size, 2, 16);
        address[] memory everyone = _members(seed, size);
        address[] memory first = new address[](size - 1);
        for (uint256 i = 0; i < size - 1; i++) first[i] = everyone[i];

        bytes32[] memory firstLeaves = _ubiLeaves(first);
        _setUbiRoot(TestMerkle.root(firstLeaves));
        _claimUbi(first[0], TestMerkle.proof(firstLeaves, 0));
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, UBI_CONTRIBUTOR));
        _claimUbi(everyone[size - 1], new bytes32[](0));

        bytes32[] memory allLeaves = _ubiLeaves(everyone);
        _setUbiRoot(TestMerkle.root(allLeaves));
        _claimUbi(everyone[size - 1], TestMerkle.proof(allLeaves, size - 1));
        assertEq(badges.balanceOf(everyone[size - 1], UBI_CONTRIBUTOR), 1);
        if (size > 2) {
            // An old proof against the replaced root no longer verifies.
            vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, UBI_CONTRIBUTOR));
            _claimUbi(first[1], TestMerkle.proof(firstLeaves, 1));
        }

        _setUbiRoot(bytes32(0));
        vm.expectRevert(BlockSlideBadges.UbiListClosed.selector);
        _claimUbi(everyone[1], TestMerkle.proof(allLeaves, 1));
        assertEq(badges.balanceOf(first[0], UBI_CONTRIBUTOR), 1);
    }

    function testFuzz_Ubi_RandomProofsFail(address player, bytes32 root, bytes32[] memory proof) public {
        vm.assume(root != bytes32(0) && root != badges.ubiContributorLeaf(player));
        _setUbiRoot(root);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, UBI_CONTRIBUTOR));
        _claimUbi(player, proof);
    }

    // ─── Owner ────────────────────────────────────────────────────────────────

    function testFuzz_OwnerActions_OnlyTheSafe(address caller, uint32 raceId, bytes32 root) public {
        vm.assume(caller != SAFE);
        raceId = uint32(bound(raceId, 1, type(uint32).max));
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, caller));
        badges.setRaceRoot(raceId, root);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, caller));
        badges.setUbiContributorRoot(root);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, caller));
        badges.setMetadataBase("https://evil.example/");
        assertEq(badges.raceRoot(raceId), bytes32(0));
        assertEq(badges.ubiContributorRoot(), bytes32(0));
        assertEq(badges.uri(1), string.concat(BASE, "1.json"));
    }

    function test_SetMetadataBase_ChangesEveryUri() public {
        vm.expectEmit(false, false, false, true, address(badges));
        emit MetadataBaseSet("ipfs://bafy/");
        vm.prank(SAFE);
        badges.setMetadataBase("ipfs://bafy/");
        assertEq(badges.uri(2), "ipfs://bafy/2.json");
        assertEq(badges.contractURI(), "ipfs://bafy/collection.json");
    }
}

/// The badges against the real Game2048 behind an ERC1967 proxy: the getters, the streak rules and
/// a 2048 game as the game itself records them.
contract BlockSlideBadgesGameTest is Test {
    Game2048 game;
    BlockSlideBadges badges;
    MockIdentity id;

    address constant SAFE = 0x53C12c3F238F41a57282579aC659A1741375C773;
    address alice = makeAddr("alice");
    bytes32 constant SEED = bytes32(uint256(0xbad9e5));

    uint256 constant FIRST_GAME = 1;
    uint256 constant REACHED_512 = 2;
    uint256 constant REACHED_1024 = 3;
    uint256 constant FIRST_2048 = 4;
    uint256 constant STREAK_3 = 5;
    uint256 constant STREAK_7 = 6;

    function setUp() public {
        MockERC20 token = new MockERC20();
        id = new MockIdentity();
        Game2048 impl = new Game2048(makeAddr("ubi"));
        ERC1967Proxy proxy =
            new ERC1967Proxy(address(impl), abi.encodeCall(Game2048.initialize, (address(token), address(id))));
        game = Game2048(address(proxy));
        badges = new BlockSlideBadges(IGame2048Stats(address(game)), SAFE, "https://blockslide.app/badges/metadata/");
        vm.warp(1_780_000_000);
    }

    function _play(address player, uint32 tile) internal {
        vm.startPrank(player);
        game.startSession(keccak256(abi.encodePacked(SEED)));
        game.submitScore(uint256(tile) * 4, tile, 100, SEED, 0);
        vm.stopPrank();
    }

    function test_TileBadges_FromRealGames() public {
        for (uint256 b = FIRST_GAME; b <= FIRST_2048; b++) assertFalse(badges.isEligible(alice, b));
        _play(alice, 64);
        assertEq(game.bestTile(alice), 64);
        assertTrue(badges.isEligible(alice, FIRST_GAME));
        assertFalse(badges.isEligible(alice, REACHED_512));
        vm.prank(alice);
        badges.claim(FIRST_GAME);

        _play(alice, 512);
        assertTrue(badges.isEligible(alice, REACHED_512));
        assertFalse(badges.isEligible(alice, REACHED_1024));
        _play(alice, 1024);
        assertTrue(badges.isEligible(alice, REACHED_1024));
        assertFalse(badges.isEligible(alice, FIRST_2048));
        _play(alice, 2048);
        assertEq(game.bestTile(alice), 2048);
        for (uint256 b = REACHED_512; b <= FIRST_2048; b++) {
            vm.prank(alice);
            badges.claim(b);
            assertTrue(badges.hasBadge(alice, b));
        }
        // A later, smaller game doesn't change bestTile or the badges.
        _play(alice, 256);
        assertTrue(badges.isEligible(alice, FIRST_2048));
    }

    function test_StartingAGameWithoutSubmittingIsNotAFirstGame() public {
        vm.prank(alice);
        game.startSession(keccak256(abi.encodePacked(SEED)));
        assertFalse(badges.isEligible(alice, FIRST_GAME));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, FIRST_GAME));
        badges.claim(FIRST_GAME);
    }

    function test_ThreeAndSevenDayStreaks_FromDailyGames() public {
        for (uint256 day = 1; day <= 7; day++) {
            _play(alice, 128);
            assertEq(game.streakCount(alice), day);
            assertEq(badges.isEligible(alice, STREAK_3), day >= 3);
            if (day == 3) {
                vm.prank(alice);
                badges.claim(STREAK_3);
            }
            if (day < 7) {
                vm.prank(alice);
                vm.expectRevert(abi.encodeWithSelector(BlockSlideBadges.NotEligible.selector, STREAK_7));
                badges.claim(STREAK_7);
                vm.warp(block.timestamp + 25 hours);
            }
        }
        vm.prank(alice);
        badges.claim(STREAK_7);
        assertTrue(badges.hasBadge(alice, 6));

        // A missed day with no shield resets the streak at the next game; the badges stay.
        vm.warp(block.timestamp + 3 days);
        _play(alice, 128);
        assertEq(game.streakCount(alice), 1);
        assertFalse(badges.isEligible(alice, STREAK_3));
        assertFalse(badges.isEligible(alice, STREAK_7));
        assertTrue(badges.hasBadge(alice, 5));
        assertTrue(badges.hasBadge(alice, 6));
    }

    function test_SameDayGamesDontExtendTheStreak() public {
        for (uint256 i = 0; i < 10; i++) {
            _play(alice, 64);
            vm.warp(block.timestamp + 1 hours);
        }
        assertEq(game.streakCount(alice), 1);
        assertFalse(badges.isEligible(alice, STREAK_3));
    }
}
