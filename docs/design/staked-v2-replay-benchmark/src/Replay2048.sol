// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// Throwaway benchmark (not for the PR): a straight port of frontend/src/lib/gameLogic.ts,
/// replaying a packed move list (2 bits per move: 0 up, 1 down, 2 left, 3 right).
contract Replay2048 {
    struct Result { uint256 score; uint32 highestTile; uint256 moveCount; bool won; bool over; }

    function replay(bytes32 seed, bytes calldata moves, uint256 sent) external pure returns (Result memory r) {
        uint32[16] memory b;
        uint32 s = uint32(uint256(seed));
        s = _spawn(b, s);
        s = _spawn(b, s);
        r.highestTile = _max(b);
        for (uint256 k; k < sent; k++) {
            if (r.over || r.won) break;
            uint8 dir = uint8(moves[k >> 2]) >> uint8((k & 3) * 2) & 3;
            (bool changed, uint256 gained) = _move(b, dir);
            if (!changed) continue;
            s = _spawn(b, s);
            r.score += gained;
            r.moveCount++;
            uint32 h = _max(b);
            if (h > r.highestTile) r.highestTile = h;
            r.won = h >= 2048;
            r.over = !r.won && !_canMove(b);
        }
    }

    function _next(uint32 s) private pure returns (uint32 s2, uint32 out) {
        unchecked {
            s2 = s + 0x6d2b79f5;
            uint32 t = _imul(s2 ^ (s2 >> 15), 1 | s2);
            t = (t + _imul(t ^ (t >> 7), 61 | t)) ^ t;
            out = t ^ (t >> 14);
        }
    }

    function _imul(uint32 a, uint32 b) private pure returns (uint32) {
        unchecked { return uint32(uint256(a) * uint256(b)); }
    }

    function _spawn(uint32[16] memory b, uint32 s) private pure returns (uint32) {
        uint256[16] memory empties;
        uint256 n;
        for (uint256 i; i < 16; i++) if (b[i] == 0) empties[n++] = i;
        if (n == 0) return s;
        uint32 r;
        (s, r) = _next(s);
        uint256 idx = empties[(uint256(r) * n) >> 32];
        (s, r) = _next(s);
        b[idx] = r <= 3865470566 ? 2 : 4; // rng() < 0.9
        return s;
    }

    function _idx(uint8 dir, uint256 line, uint256 k) private pure returns (uint256) {
        if (dir == 2) return line * 4 + k;        // left
        if (dir == 3) return line * 4 + (3 - k);  // right
        if (dir == 0) return k * 4 + line;        // up
        return (3 - k) * 4 + line;                // down
    }

    function _move(uint32[16] memory b, uint8 dir) private pure returns (bool changed, uint256 gained) {
        for (uint256 line; line < 4; line++) {
            uint32[4] memory row;
            uint256 n;
            for (uint256 k; k < 4; k++) { uint32 v = b[_idx(dir, line, k)]; if (v != 0) row[n++] = v; }
            uint32[4] memory out;
            uint256 o;
            for (uint256 i; i < n; ) {
                if (i + 1 < n && row[i] == row[i + 1]) { out[o++] = row[i] * 2; gained += row[i] * 2; i += 2; }
                else { out[o++] = row[i]; i++; }
            }
            for (uint256 k; k < 4; k++) {
                uint256 at = _idx(dir, line, k);
                if (b[at] != out[k]) { changed = true; b[at] = out[k]; }
            }
        }
    }

    function _max(uint32[16] memory b) private pure returns (uint32 m) {
        for (uint256 i; i < 16; i++) if (b[i] > m) m = b[i];
    }

    function _canMove(uint32[16] memory b) private pure returns (bool) {
        for (uint256 i; i < 16; i++) {
            if (b[i] == 0) return true;
            if (i % 4 < 3 && b[i] == b[i + 1]) return true;
            if (i < 12 && b[i] == b[i + 4]) return true;
        }
        return false;
    }
}
