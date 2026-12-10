// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// Throwaway benchmark: the same engine with the board packed into one word (16 cells x 8 bits,
/// each cell the tile's exponent) and every line handled in stack variables.
contract ReplayPacked {
    function replay(bytes32 seed, bytes calldata moves, uint256 sent)
        external pure returns (uint256 score, uint256 highestTile, uint256 moveCount, bool won)
    {
        unchecked {
            uint256 b;
            uint32 s = uint32(uint256(seed));
            uint256 hi;
            uint256 e;
            (b, s, e) = _spawn(b, s); if (e > hi) hi = e;
            (b, s, e) = _spawn(b, s); if (e > hi) hi = e;
            bool over;
            for (uint256 k; k < sent; k++) {
                if (over || won) break;
                uint256 dir = (uint8(moves[k >> 2]) >> ((k & 3) * 2)) & 3;
                (uint256 nb, uint256 gained, uint256 mx) = _move(b, dir);
                if (nb == b) continue;
                (b, s, e) = _spawn(nb, s);
                if (mx > hi) hi = mx;
                if (e > hi) hi = e;
                score += gained;
                moveCount++;
                won = hi >= 11;
                over = !won && !_canMove(b);
            }
            highestTile = 1 << hi;
        }
    }

    function _next(uint32 s) private pure returns (uint32 s2, uint32 out) {
        unchecked {
            s2 = s + 0x6d2b79f5;
            uint32 x = s2 ^ (s2 >> 15);
            uint32 t = uint32(uint256(x) * uint256(1 | s2));
            t = (t + uint32(uint256(t ^ (t >> 7)) * uint256(61 | t))) ^ t;
            out = t ^ (t >> 14);
        }
    }

    function _spawn(uint256 b, uint32 s) private pure returns (uint256, uint32, uint256) {
        unchecked {
            uint256 n;
            for (uint256 i; i < 16; i++) if ((b >> (i * 8)) & 0xff == 0) n++;
            if (n == 0) return (b, s, 0);
            uint32 r;
            (s, r) = _next(s);
            uint256 m = (uint256(r) * n) >> 32;
            (s, r) = _next(s);
            uint256 v = r <= 3865470566 ? 1 : 2;
            for (uint256 i; i < 16; i++) {
                if ((b >> (i * 8)) & 0xff == 0) {
                    if (m == 0) return (b | (v << (i * 8)), s, v);
                    m--;
                }
            }
            return (b, s, v);
        }
    }

    function _at(uint256 dir, uint256 line, uint256 k) private pure returns (uint256) {
        unchecked {
            if (dir == 2) return (line * 4 + k) * 8;
            if (dir == 3) return (line * 4 + 3 - k) * 8;
            if (dir == 0) return (k * 4 + line) * 8;
            return ((3 - k) * 4 + line) * 8;
        }
    }

    function _move(uint256 b, uint256 dir) private pure returns (uint256 nb, uint256 gained, uint256 mx) {
        unchecked {
            nb = b;
            for (uint256 line; line < 4; line++) {
                uint256 p0 = _at(dir, line, 0); uint256 p1 = _at(dir, line, 1);
                uint256 p2 = _at(dir, line, 2); uint256 p3 = _at(dir, line, 3);
                uint256 y0; uint256 y1; uint256 y2; uint256 y3; uint256 c;
                uint256 v = (b >> p0) & 0xff; if (v != 0) { y0 = v; c = 1; }
                v = (b >> p1) & 0xff; if (v != 0) { if (c == 0) y0 = v; else y1 = v; c++; }
                v = (b >> p2) & 0xff; if (v != 0) { if (c == 0) y0 = v; else if (c == 1) y1 = v; else y2 = v; c++; }
                v = (b >> p3) & 0xff; if (v != 0) { if (c == 0) y0 = v; else if (c == 1) y1 = v; else if (c == 2) y2 = v; else y3 = v; }
                uint256 z0; uint256 z1; uint256 z2; uint256 z3;
                if (y0 != 0 && y0 == y1) {
                    z0 = y0 + 1; gained += 1 << z0; if (z0 > mx) mx = z0;
                    if (y2 != 0 && y2 == y3) { z1 = y2 + 1; gained += 1 << z1; if (z1 > mx) mx = z1; }
                    else { z1 = y2; z2 = y3; }
                } else {
                    z0 = y0;
                    if (y1 != 0 && y1 == y2) { z1 = y1 + 1; gained += 1 << z1; if (z1 > mx) mx = z1; z2 = y3; }
                    else {
                        z1 = y1;
                        if (y2 != 0 && y2 == y3) { z2 = y2 + 1; gained += 1 << z2; if (z2 > mx) mx = z2; }
                        else { z2 = y2; z3 = y3; }
                    }
                }
                uint256 mask = ~((0xff << p0) | (0xff << p1) | (0xff << p2) | (0xff << p3));
                nb = (nb & mask) | (z0 << p0) | (z1 << p1) | (z2 << p2) | (z3 << p3);
            }
        }
    }

    function _canMove(uint256 b) private pure returns (bool) {
        unchecked {
            for (uint256 i; i < 16; i++) {
                uint256 v = (b >> (i * 8)) & 0xff;
                if (v == 0) return true;
                if (i % 4 < 3 && v == (b >> ((i + 1) * 8)) & 0xff) return true;
                if (i < 12 && v == (b >> ((i + 4) * 8)) & 0xff) return true;
            }
            return false;
        }
    }
}
