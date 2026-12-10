// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { IERC1155Receiver } from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";

interface IBadgeClaim {
    function claim(uint256 badgeId) external;
}

/// A contract wallet that accepts ERC-1155 tokens and, while receiving one, tries to claim the same
/// badge again. Records how that second claim ended.
contract ReentrantBadgeClaimer is IERC1155Receiver {
    IBadgeClaim public immutable badges;
    bool public reentered;
    bytes public reentryError;

    constructor(IBadgeClaim badges_) {
        badges = badges_;
    }

    function claim(uint256 badgeId) external {
        badges.claim(badgeId);
    }

    function onERC1155Received(address, address, uint256 id, uint256, bytes calldata) external returns (bytes4) {
        if (!reentered) {
            reentered = true;
            try badges.claim(id) {} catch (bytes memory err) {
                reentryError = err;
            }
        }
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC1155BatchReceived.selector;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC1155Receiver).interfaceId;
    }
}

/// A contract wallet with no ERC-1155 receiver hook.
contract NonReceiverWallet {
    function claim(IBadgeClaim badges, uint256 badgeId) external {
        badges.claim(badgeId);
    }
}
