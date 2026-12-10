// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { ERC1155 } from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { MerkleProof } from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import { Strings } from "@openzeppelin/contracts/utils/Strings.sol";

/// The two Game2048 getters the badges read. Both are public mappings on every implementation
/// behind the Game2048 proxy, V1 to today; a game upgrade must keep them and their meaning.
interface IGame2048Stats {
    function bestTile(address player) external view returns (uint32);
    function streakCount(address player) external view returns (uint256);
}

/// @title BlockSlide achievement badges
/// @notice Soulbound ERC-1155. Players claim their own badges, at most one of each per wallet:
///   1             First game        Game2048.bestTile(player) > 0 (every submitted game records a tile)
///   2             Reached 512       Game2048.bestTile(player) >= 512
///   3             Reached 1024      Game2048.bestTile(player) >= 1024
///   4             First 2048        Game2048.bestTile(player) >= 2048
///   5             3-day streak      Game2048.streakCount(player) >= 3
///   6             7-day streak      Game2048.streakCount(player) >= 7
///   7             30-day streak     Game2048.streakCount(player) >= 30
///   8             First UBI contribution   a Merkle proof against the contributor root the owner sets
///   1000 + raceId Race top 10       a Merkle proof against the root the owner set for that race
/// Badges can't be transferred, approved or burned, and nobody (the owner included) can mint one to
/// someone else or take one back. The owner (the team Safe) only sets the two kinds of Merkle root
/// and the metadata URL. Design: docs/design/ACHIEVEMENT_BADGES.md
contract BlockSlideBadges is ERC1155, Ownable {
    string public constant name = "BlockSlide Badges";
    string public constant symbol = "BSBADGE";

    uint256 public constant FIRST_GAME = 1;
    uint256 public constant REACHED_512 = 2;
    uint256 public constant REACHED_1024 = 3;
    uint256 public constant FIRST_2048 = 4;
    uint256 public constant STREAK_3 = 5;
    uint256 public constant STREAK_7 = 6;
    uint256 public constant STREAK_30 = 7;
    /// Read from a list, not from the game: Game2048 keeps no per-player record of UBI contributions.
    uint256 public constant UBI_CONTRIBUTOR = 8;
    /// Race badge ids are RACE_BADGE_BASE + raceId (raceId >= 1), so they never meet ids 1–8.
    uint256 public constant RACE_BADGE_BASE = 1000;

    uint32 public constant TILE_512 = 512;
    uint32 public constant TILE_1024 = 1024;
    uint32 public constant TILE_2048 = 2048;
    uint256 public constant STREAK_3_DAYS = 3;
    uint256 public constant STREAK_7_DAYS = 7;
    uint256 public constant STREAK_30_DAYS = 30;

    /// The Game2048 proxy.
    IGame2048Stats public immutable game;

    /// Merkle root of a race's top-10 wallets (see raceLeaf). Zero: that race has no claims.
    mapping(uint32 raceId => bytes32 root) public raceRoot;

    /// Merkle root of the wallets that have made a UBI contribution (see ubiContributorLeaf). The
    /// owner replaces it with a longer list as new contributions come in. Zero: no claims.
    bytes32 public ubiContributorRoot;

    string private _metadataBase;

    event BadgeClaimed(address indexed player, uint256 indexed badgeId);
    event RaceRootSet(uint32 indexed raceId, bytes32 root);
    event UbiContributorRootSet(bytes32 root);
    event MetadataBaseSet(string base);

    error Soulbound();
    error AlreadyClaimed(uint256 badgeId);
    error NotEligible(uint256 badgeId);
    error UnknownBadge(uint256 badgeId);
    error RaceClosed(uint32 raceId);
    error UbiListClosed();
    error InvalidRaceId();
    error GameNotContract();

    constructor(IGame2048Stats game_, address owner_, string memory metadataBase_) ERC1155("") Ownable(owner_) {
        if (address(game_).code.length == 0) revert GameNotContract();
        // Both getters must answer, so a wrong address fails here instead of leaving every claim to revert.
        game_.bestTile(address(0));
        game_.streakCount(address(0));
        game = game_;
        _metadataBase = metadataBase_;
        emit MetadataBaseSet(metadataBase_);
    }

    // ─── Claims ───────────────────────────────────────────────────────────────

    /// Claim one of the badges read from the game (ids 1–7) to your own wallet.
    function claim(uint256 badgeId) external {
        if (!isEligible(msg.sender, badgeId)) revert NotEligible(badgeId);
        _award(msg.sender, badgeId);
    }

    /// Claim the top-10 badge of race `raceId` to your own wallet, with your proof from the race's list.
    function claimRace(uint32 raceId, bytes32[] calldata proof) external {
        uint256 badgeId = raceBadgeId(raceId);
        bytes32 root = raceRoot[raceId];
        if (root == bytes32(0)) revert RaceClosed(raceId);
        if (!MerkleProof.verifyCalldata(proof, root, raceLeaf(raceId, msg.sender))) revert NotEligible(badgeId);
        _award(msg.sender, badgeId);
    }

    /// Claim First UBI contribution to your own wallet, with your proof from the contributor list.
    function claimUbiContributor(bytes32[] calldata proof) external {
        bytes32 root = ubiContributorRoot;
        if (root == bytes32(0)) revert UbiListClosed();
        if (!MerkleProof.verifyCalldata(proof, root, ubiContributorLeaf(msg.sender))) revert NotEligible(UBI_CONTRIBUTOR);
        _award(msg.sender, UBI_CONTRIBUTOR);
    }

    // ─── Views ────────────────────────────────────────────────────────────────

    /// Whether `player` meets the rule of a badge read from the game (ids 1–7) right now. Reverts
    /// for any other id, including the list badges (UBI contributor and races).
    function isEligible(address player, uint256 badgeId) public view returns (bool) {
        if (badgeId >= FIRST_GAME && badgeId <= FIRST_2048) {
            uint32 tile = game.bestTile(player);
            if (badgeId == FIRST_GAME) return tile != 0;
            if (badgeId == REACHED_512) return tile >= TILE_512;
            if (badgeId == REACHED_1024) return tile >= TILE_1024;
            return tile >= TILE_2048;
        }
        if (badgeId >= STREAK_3 && badgeId <= STREAK_30) {
            uint256 streak = game.streakCount(player);
            if (badgeId == STREAK_3) return streak >= STREAK_3_DAYS;
            if (badgeId == STREAK_7) return streak >= STREAK_7_DAYS;
            return streak >= STREAK_30_DAYS;
        }
        revert UnknownBadge(badgeId);
    }

    function hasBadge(address player, uint256 badgeId) external view returns (bool) {
        return balanceOf(player, badgeId) != 0;
    }

    function raceBadgeId(uint32 raceId) public pure returns (uint256) {
        if (raceId == 0) revert InvalidRaceId();
        return RACE_BADGE_BASE + raceId;
    }

    /// OpenZeppelin StandardMerkleTree leaf for ["address", "uint32"]: double-hashed, so a leaf can
    /// never be passed off as an inner node. The race id binds a proof to one race.
    function raceLeaf(uint32 raceId, address player) public pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(player, raceId))));
    }

    /// OpenZeppelin StandardMerkleTree leaf for ["address"]. A race leaf hashes 64 bytes and this one
    /// 32, so a proof from one kind of list can never be used for the other.
    function ubiContributorLeaf(address player) public pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(player))));
    }

    /// `<metadata base><id>.json`, e.g. https://blockslide.app/badges/metadata/1.json
    function uri(uint256 badgeId) public view override returns (string memory) {
        return string.concat(_metadataBase, Strings.toString(badgeId), ".json");
    }

    /// Collection metadata, for explorers and marketplaces that read it.
    function contractURI() external view returns (string memory) {
        return string.concat(_metadataBase, "collection.json");
    }

    // ─── Owner (the team Safe) ────────────────────────────────────────────────

    /// Open a race's claims, replace a wrong list, or close claims with root 0. Claimed badges stay.
    function setRaceRoot(uint32 raceId, bytes32 root) external onlyOwner {
        if (raceId == 0) revert InvalidRaceId();
        raceRoot[raceId] = root;
        emit RaceRootSet(raceId, root);
    }

    /// Open UBI contributor claims, replace the list with a longer one, or close claims with root 0.
    /// Claimed badges stay.
    function setUbiContributorRoot(bytes32 root) external onlyOwner {
        ubiContributorRoot = root;
        emit UbiContributorRootSet(root);
    }

    function setMetadataBase(string calldata base) external onlyOwner {
        _metadataBase = base;
        emit MetadataBaseSet(base);
    }

    // ─── Soulbound ────────────────────────────────────────────────────────────

    /// Approvals could never be used, so they are refused outright.
    function setApprovalForAll(address, bool) public pure override {
        revert Soulbound();
    }

    /// Every balance change other than a mint (from == 0) is refused: no transfers and no burns.
    function _update(address from, address to, uint256[] memory ids, uint256[] memory values) internal override {
        if (from != address(0)) revert Soulbound();
        super._update(from, to, ids, values);
    }

    function _award(address player, uint256 badgeId) private {
        if (balanceOf(player, badgeId) != 0) revert AlreadyClaimed(badgeId);
        // _mint updates the balance before calling a contract wallet's onERC1155Received, so a
        // re-entrant claim of the same badge sees it and reverts.
        _mint(player, badgeId, 1, "");
        emit BadgeClaimed(player, badgeId);
    }
}
