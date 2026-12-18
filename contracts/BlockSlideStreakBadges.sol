// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { ERC1155 } from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Strings } from "@openzeppelin/contracts/utils/Strings.sol";

/// The one Game2048 getter the streak badges read: the player's current streak in days.
interface IGame2048Streak {
    function streakCount(address player) external view returns (uint256);
}

/// @title BlockSlide streak badges
/// @notice Soulbound ERC-1155, separate from Game2048 (no upgrade of the game is involved). A player claims a
///         tier to their own wallet while their current streak is at or above it. One of each tier per wallet.
///         Tier ids are the streak length in days: 3, 7, 14 and 30.
///
///         Claims are only possible while the streak is at or above the tier. A badge once claimed stays, even
///         after the streak ends. Nothing can be transferred, approved or burned. Nobody can mint to someone else.
///         The owner (the team Safe) has one power: setting the metadata base URL that badge images are read from.
contract BlockSlideStreakBadges is ERC1155, Ownable {
    string public constant name = "BlockSlide Streak Badges";
    string public constant symbol = "BSSTREAK";

    uint256 public constant TIER_3 = 3;
    uint256 public constant TIER_7 = 7;
    uint256 public constant TIER_14 = 14;
    uint256 public constant TIER_30 = 30;

    /// The Game2048 proxy.
    IGame2048Streak public immutable game;

    string private _metadataBase;

    event BadgeClaimed(address indexed player, uint256 indexed tier, uint256 streak);
    event MetadataBaseSet(string base);

    error UnknownTier(uint256 tier);
    error StreakBelowTier(uint256 tier, uint256 streak);
    error AlreadyClaimed(uint256 tier);
    error Soulbound();
    error GameNotContract();

    constructor(IGame2048Streak game_, address owner_, string memory metadataBase_) ERC1155("") Ownable(owner_) {
        if (address(game_).code.length == 0) revert GameNotContract();
        // Must answer, so a wrong address fails at deploy instead of leaving every claim to revert.
        game_.streakCount(address(0));
        game = game_;
        _metadataBase = metadataBase_;
        emit MetadataBaseSet(metadataBase_);
    }

    // ─── Claims ───────────────────────────────────────────────────────────────

    /// Claim the badge for `tier` to your own wallet. Needs your current streak to be at least `tier`.
    function claim(uint256 tier) external {
        if (!isTier(tier)) revert UnknownTier(tier);
        uint256 streak = game.streakCount(msg.sender);
        if (streak < tier) revert StreakBelowTier(tier, streak);
        if (balanceOf(msg.sender, tier) != 0) revert AlreadyClaimed(tier);
        _mint(msg.sender, tier, 1, "");
        emit BadgeClaimed(msg.sender, tier, streak);
    }

    // ─── Views ────────────────────────────────────────────────────────────────

    function isTier(uint256 tier) public pure returns (bool) {
        return tier == TIER_3 || tier == TIER_7 || tier == TIER_14 || tier == TIER_30;
    }

    /// Whether `player` could claim `tier` right now (a claimed tier is not claimable again).
    function isClaimable(address player, uint256 tier) external view returns (bool) {
        return isTier(tier) && balanceOf(player, tier) == 0 && game.streakCount(player) >= tier;
    }

    function hasBadge(address player, uint256 tier) external view returns (bool) {
        return balanceOf(player, tier) != 0;
    }

    /// `<metadata base><tier>.json`, e.g. https://blockslide.app/badges/streak/7.json
    function uri(uint256 tier) public view override returns (string memory) {
        return string.concat(_metadataBase, Strings.toString(tier), ".json");
    }

    // ─── Owner (the team Safe) ────────────────────────────────────────────────

    function setMetadataBase(string calldata base) external onlyOwner {
        _metadataBase = base;
        emit MetadataBaseSet(base);
    }

    // ─── Soulbound ────────────────────────────────────────────────────────────

    /// Approvals could never be used, so they are refused outright.
    function setApprovalForAll(address, bool) public pure override {
        revert Soulbound();
    }

    /// Every balance change other than a claim's mint (from == 0) is refused: no transfers and no burns.
    function _update(address from, address to, uint256[] memory ids, uint256[] memory values) internal override {
        if (from != address(0)) revert Soulbound();
        super._update(from, to, ids, values);
    }
}
