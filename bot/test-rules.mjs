// Unit tests for rules.mjs (no engine, no browser):  node bot/test-rules.mjs
// 0. Hand-worked cases, written out by hand from the rules of 2048: lines, and one board in each direction.
// 1. slide() equals a second, separately written copy of the textbook rule (drop the gaps, merge equal neighbours
//    once from the leading edge, pad) on every line of ranks 0-17. It is the same rule, so this catches slips in
//    either copy, not a wrong rule: the hand-worked cases and engine/test-move-table.mjs (the engine's own move
//    table) check the rule itself.
// 2. afterstate() on random boards equals that reference applied cell by cell, for all four directions.
// 3. glibcRand() reproduces known glibc rand() outputs.
// 4. spawnedRank() and the score identity behave on hand-made cases.
import { slide, afterstate, legalMoves, tileSum, spawnedRank, glibcRand, boardString } from './rules.mjs';

let failures = 0;
const check = (ok, what) => { if (!ok) { failures++; console.log('FAIL', what); } };

// 0. Hand-worked lines (ranks, leading edge first: the edge the tiles move toward)...
for (const [line, want] of [
  [[1, 1, 1, 1], [2, 2, 0, 0]], [[2, 1, 1, 0], [2, 2, 0, 0]], [[1, 1, 2, 0], [2, 2, 0, 0]], [[1, 0, 1, 1], [2, 1, 0, 0]],
  [[2, 2, 1, 1], [3, 2, 0, 0]], [[0, 0, 0, 1], [1, 0, 0, 0]], [[1, 2, 1, 2], [1, 2, 1, 2]], [[3, 3, 3, 0], [4, 3, 0, 0]],
  [[0, 2, 0, 2], [3, 0, 0, 0]], [[1, 1, 0, 2], [2, 2, 0, 0]], [[0, 0, 0, 0], [0, 0, 0, 0]], [[5, 5, 5, 5], [6, 6, 0, 0]],
]) check(slide(line).out.join() === want.join(), `hand-worked line ${line} -> ${slide(line).out}, expected ${want}`);
// ...and one board (row by row, top row first) moved in each direction.
{
  const b = [1, 1, 2, 2, /**/ 0, 1, 0, 1, /**/ 3, 0, 0, 3, /**/ 1, 2, 3, 4];
  const want = {
    l: [2, 3, 0, 0, /**/ 2, 0, 0, 0, /**/ 4, 0, 0, 0, /**/ 1, 2, 3, 4],
    r: [0, 0, 2, 3, /**/ 0, 0, 0, 2, /**/ 0, 0, 0, 4, /**/ 1, 2, 3, 4],
    u: [1, 2, 2, 2, /**/ 3, 2, 3, 1, /**/ 1, 0, 0, 3, /**/ 0, 0, 0, 4],
    d: [0, 0, 0, 2, /**/ 1, 0, 0, 1, /**/ 3, 2, 2, 3, /**/ 1, 2, 3, 4],
  };
  for (const d of 'lrud') check(afterstate(b, d).board.join() === want[d].join(), `hand-worked board ${d}: got ${afterstate(b, d).board}`);
}
console.log(`hand-worked cases: ${failures ? 'FAILED' : 'passed'}`);

// The second copy of the rule: cells listed leading edge first (the edge the tiles move toward).
function refSlide(lead) {
  const tiles = lead.filter(Boolean), out = [];
  for (let k = 0; k < tiles.length; k++) {
    if (k + 1 < tiles.length && tiles[k] === tiles[k + 1]) { out.push(tiles[k] + 1); k++; }
    else out.push(tiles[k]);
  }
  while (out.length < lead.length) out.push(0);
  return out;
}
// 1. every line of four cells with ranks 0-17.
let lines = 0;
for (let i = 0; i < 18 ** 4; i++) {
  const lead = [i % 18, Math.floor(i / 18) % 18, Math.floor(i / 324) % 18, Math.floor(i / 5832) % 18];
  const ours = slide(lead).out, ref = refSlide(lead);
  if (ours.join() !== ref.join()) { check(false, `slide ${lead} -> ours ${ours} reference ${ref}`); if (failures > 5) break; }
  lines++;
}
console.log(`slide vs reference: ${lines} lines checked`);

// 2. random boards, all directions, against the reference applied cell by cell.
function refAfter(b, dir) {
  const out = b.slice();
  for (let i = 0; i < 4; i++) {
    const cells = { u: [0, 1, 2, 3].map(r => 4 * r + i), d: [3, 2, 1, 0].map(r => 4 * r + i), l: [0, 1, 2, 3].map(c => 4 * i + c), r: [3, 2, 1, 0].map(c => 4 * i + c) }[dir];
    const res = refSlide(cells.map(k => b[k]));
    cells.forEach((k, n) => { out[k] = res[n]; });
  }
  return out;
}
const rnd = glibcRand(12345);
for (let t = 0; t < 200000; t++) {
  const b = Array.from({ length: 16 }, () => (rnd() % 3 === 0 ? 0 : 1 + (rnd() % 12)));
  for (const d of 'ulrd') {
    const a = afterstate(b, d), ref = refAfter(b, d);
    if (a.board.join() !== ref.join()) { check(false, `afterstate ${boardString(b)} ${d}`); break; }
    check(a.moved === (ref.join() !== b.join()), `moved flag ${boardString(b)} ${d}`);
  }
  if (failures > 5) break;
}
console.log('afterstate vs reference: 200,000 random boards x 4 directions');

// Orientation: the four engine self-test boards each have exactly one legal move.
check(legalMoves([1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]).join() === 'r', 'self-test board 1 only r');
check(legalMoves([0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 2]).join() === 'l', 'self-test board 2 only l');
check(legalMoves([1, 2, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).join() === 'd', 'self-test board 3 only d');
check(legalMoves([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 1, 2]).join() === 'u', 'self-test board 4 only u');

// 3. glibc rand() reference values (from glibc itself).
const ref = { 1: [1804289383, 846930886, 1681692777, 1714636915, 1957747793], 2001: [215583612, 99889016, 170899107, 1107339941] };
for (const [seed, want] of Object.entries(ref)) { const r = glibcRand(+seed); check(want.every(w => r() === w), `glibc rand seed ${seed}`); }

// 4. spawn detection and score identity.
const before = [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];               // 2 2 . . / ...
const after = afterstate(before, 'l').board;                                    // 4 . . .
check(after[0] === 2 && after[1] === 0, 'merge 2+2 -> 4');
check(afterstate(before, 'l').gained === 4, 'merge gains 4 points');
const withSpawn2 = after.slice(); withSpawn2[15] = 1;
const withSpawn4 = after.slice(); withSpawn4[15] = 2;
check(spawnedRank(before, 'l', withSpawn2) === 1, 'detects a spawned 2');
check(spawnedRank(before, 'l', withSpawn4) === 2, 'detects a spawned 4');
check(spawnedRank(before, 'l', after) === 0, 'no spawn is a desync');
const two = withSpawn2.slice(); two[14] = 1;
check(spawnedRank(before, 'l', two) === 0, 'two new tiles is a desync');
check(spawnedRank(before, 'r', withSpawn2) === 0, 'wrong direction is a desync');
check(tileSum(withSpawn2) - 4 * 0 === 4, 'score identity: one merged 4 = 4 points');
check(tileSum([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) - 4 * 1 === 0, 'score identity: a spawned 4 = 0 points');
check(tileSum([11, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) === 20480, 'a 2048 tile made only from 2s is worth 20,480 points');

console.log(failures ? `${failures} FAILURE(S)` : 'all rules tests passed');
process.exit(failures ? 1 : 0);
