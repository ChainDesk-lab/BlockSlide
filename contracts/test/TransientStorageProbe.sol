// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// Test-only. Exercises EIP-1153 transient storage (TSTORE/TLOAD), which the Game2048
/// UBI upgrade's nonReentrant guard (ReentrancyGuardTransient) relies on.
/// Used by scripts/checks/check-transient-storage.ts on a Celo mainnet fork.
contract TransientStorageProbe {
    uint256 public lastSeen;

    /// Stores `value` in transient slot `slot` and reads it back in the same call.
    function roundTrip(uint256 slot, uint256 value) external returns (uint256 got) {
        assembly {
            tstore(slot, value)
            got := tload(slot)
        }
    }

    /// Stores `value` in transient slot `slot` and records what a second, nested call
    /// in the same transaction reads (it must see the value).
    function storeThenReadNested(uint256 slot, uint256 value) external returns (uint256) {
        assembly {
            tstore(slot, value)
        }
        lastSeen = this.read(slot);
        return lastSeen;
    }

    /// Reads transient slot `slot`. In a new transaction it must be 0 again.
    function read(uint256 slot) external view returns (uint256 got) {
        assembly {
            got := tload(slot)
        }
    }
}
