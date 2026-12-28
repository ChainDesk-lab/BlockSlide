// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

contract MockIdentity {
    mapping(address => bool) private _whitelisted;
    /// connected account => the verified wallet it belongs to (GoodDollar's "connected accounts").
    mapping(address => address) private _connectedTo;

    function whitelist(address user) external {
        _whitelisted[user] = true;
    }

    function blacklist(address user) external {
        _whitelisted[user] = false;
    }

    /// Connects `account` to the verified wallet `root`.
    function connect(address account, address root) external {
        _connectedTo[account] = root;
    }

    function isWhitelisted(address user) external view returns (bool) {
        return _whitelisted[user];
    }

    /// As GoodDollar IdentityV2: the wallet itself if verified, its verified root if connected, else 0.
    function getWhitelistedRoot(address user) external view returns (address) {
        if (_whitelisted[user]) return user;
        address root = _connectedTo[user];
        if (root != address(0) && _whitelisted[root]) return root;
        return address(0);
    }
}
