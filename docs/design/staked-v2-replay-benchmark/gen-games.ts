// Plays games with the app's own engine (frontend/src/lib/gameLogic.ts) using a simple expectimax bot,
// and records the moves, so the Solidity replays can be checked against it and their gas measured.
// Run from frontend/: npx vite-node ../docs/design/staked-v2-replay-benchmark/gen-games.ts
import { writeFileSync } from "node:fs";
const here = new URL(".", import.meta.url).pathname;
const { initGame, applyMove } = await import(new URL("../../../frontend/src/lib/gameLogic.ts", import.meta.url).href);
type Dir = "up" | "down" | "left" | "right";
const DIRS: Dir[] = ["up", "down", "left", "right"];
const code = (d: Dir) => DIRS.indexOf(d);
// Lookahead helpers (slide only; the real move uses the app's applyMove and RNG).
const LINES: Record<Dir, number[][]> = {
  left:  [0,1,2,3].map((r) => [0,1,2,3].map((c) => r*4+c)),
  right: [0,1,2,3].map((r) => [3,2,1,0].map((c) => r*4+c)),
  up:    [0,1,2,3].map((c) => [0,1,2,3].map((r) => r*4+c)),
  down:  [0,1,2,3].map((c) => [3,2,1,0].map((r) => r*4+c)),
};
function slide(b: number[], d: Dir): number[] | null {
  const out = b.slice(); let moved = false;
  for (const line of LINES[d]) {
    const vals = line.map((i) => b[i]).filter(Boolean); const res: number[] = [];
    for (let i = 0; i < vals.length; i++) { if (vals[i] === vals[i+1]) { res.push(vals[i]*2); i++; } else res.push(vals[i]); }
    while (res.length < 4) res.push(0);
    line.forEach((idx, k) => { if (out[idx] !== res[k]) moved = true; out[idx] = res[k]; });
  }
  return moved ? out : null;
}
function heur(b: number[]): number {
  let empty = 0, mono = 0, smooth = 0;
  const lg = b.map((v) => (v ? Math.log2(v) : 0));
  for (const v of b) if (!v) empty++;
  for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) {
    const a = lg[r*4+c], n = lg[r*4+c+1]; mono += a >= n ? 0 : (n - a) ** 2; smooth -= Math.abs(a - n);
    const u = lg[c*4+r], w = lg[(c+1)*4+r]; mono += u >= w ? 0 : (w - u) ** 2; smooth -= Math.abs(u - w);
  }
  const max = Math.max(...lg);
  return empty * 270 - mono * 47 + smooth * 10 + (lg[0] === max ? max * 100 : 0);
}
function expect(b: number[], depth: number): number {
  const empties = b.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);
  if (!empties.length) return heur(b);
  const sample = empties.length > 6 ? empties.filter((_, k) => k % 2 === 0) : empties;
  let total = 0;
  for (const i of sample) for (const [v, p] of [[2, 0.9], [4, 0.1]] as const) {
    const nb = b.slice(); nb[i] = v; total += p * best(nb, depth - 1).v;
  }
  return total / sample.length;
}
function best(b: number[], depth: number): { d: Dir | null; v: number } {
  let out: { d: Dir | null; v: number } = { d: null, v: -1e18 };
  for (const d of ["up", "left", "right", "down"] as Dir[]) {
    const nb = slide(b, d); if (!nb) continue;
    const v = depth <= 0 ? heur(nb) : expect(nb, depth);
    if (v > out.v) out = { d, v };
  }
  if (!out.d) out.v = heur(b) - 1e6;
  return out;
}
function play(seed: string, maxMoves: number, greedy: boolean, noopEvery = 0) {
  const { state, rng } = initGame(seed);
  let s = state; const moves: number[] = [];
  let i = 0;
  while (!s.over && !s.won && moves.length < maxMoves) {
    i++;
    if (noopEvery && i % noopEvery === 0) {
      // a move that may not change the board, recorded as the player sent it
      const d: Dir = "up"; moves.push(code(d)); s = applyMove(s, d, rng); continue;
    }
    const pick = (best(s.board as number[], greedy ? 2 : 1).d ?? "down") as Dir;
    moves.push(code(pick)); s = applyMove(s, pick, rng);
  }
  const packed = new Uint8Array(Math.ceil(moves.length / 4));
  moves.forEach((m, k) => { packed[k >> 2] |= m << ((k & 3) * 2); });
  return { seed, sent: moves.length, packed: "0x" + Buffer.from(packed).toString("hex"), score: s.score, highestTile: s.highestTile, moveCount: s.moveCount, over: s.over, won: s.won };
}
const seeds = ["0xe4da41bbf123f87df5988ca2c2440d28d653b3be98d9224c72d739629203a216", "0x" + "5c".repeat(32), "0x" + "01".repeat(32), "0x0559347852915a14dca31afec1bec7ba55d7f84b564d2f3a182ee1c1559fcb03"];
const games = [
  ...seeds.map((sd) => play(sd, 10_000, true)),
  play(seeds[1], 10_000, true, 7), // with no-op moves mixed in
  play(seeds[2], 200, true),
];
console.log(games.map((g) => `${g.seed.slice(0, 10)} sent=${g.sent} effective=${g.moveCount} score=${g.score} tile=${g.highestTile} won=${g.won}`).join("\n"));
writeFileSync(`${here}games.json`, JSON.stringify(games, null, 1));
