// The bot's 2048 rules (bot/rules.mjs) against the engine's own move table:  node engine/test-move-table.mjs
// No engine program and no browser are needed.
//   1. slide() equals the engine's move table on every line of ranks 0-17 (18^4 = 104,976 lines).
//   2. afterstate() on 200,000 random boards equals a board built cell by cell from that table, in all four directions.
//
// engineSlide() below is a JavaScript port of Board::BuildMoveMap in upstream/board.cc (macroxue/2048-ai). Like
// everything in engine/, this file is under the GNU General Public License, version 3 (see upstream/LICENSE).
import { slide, afterstate, glibcRand, boardString } from '../bot/rules.mjs';

let failures = 0;
const check = (ok, what) => { if (!ok) { failures++; console.log('FAIL', what); } };

// Board::BuildMoveMap, ported: line[0] is the least significant 5 bits; tiles slide toward line[N-1].
const N = 4;
function engineSlide(lineTowardEnd) {
  const line = lineTowardEnd.slice();
  let newX = N - 1, merged = false;
  for (let x = N - 1; x >= 0; --x) {
    if (!line[x]) continue;
    if (!merged && newX < N - 1 && line[x] === line[newX + 1]) { line[newX + 1] += 1; line[x] = 0; merged = true; }
    else if (newX === x) { --newX; }
    else { line[newX--] = line[x]; line[x] = 0; merged = false; }
  }
  return line;
}

// 1. every line: the bot's slide takes cells leading edge first; the engine's line has the leading edge at index 3.
let lines = 0;
for (let i = 0; i < 18 ** 4; i++) {
  const lead = [i % 18, Math.floor(i / 18) % 18, Math.floor(i / 324) % 18, Math.floor(i / 5832) % 18];
  const ours = slide(lead).out;
  const eng = engineSlide([...lead].reverse()).reverse();
  if (ours.join() !== eng.join()) { check(false, `slide ${lead} -> ours ${ours} engine ${eng}`); if (failures > 5) break; }
  lines++;
}
console.log(`slide vs engine move table: ${lines} lines checked`);

// 2. random boards, all directions, against boards built from the engine's table.
function engineAfter(b, dir) {
  const out = b.slice();
  for (let i = 0; i < 4; i++) {
    const cells = { u: [0, 1, 2, 3].map(r => 4 * r + i), d: [3, 2, 1, 0].map(r => 4 * r + i), l: [0, 1, 2, 3].map(c => 4 * i + c), r: [3, 2, 1, 0].map(c => 4 * i + c) }[dir];
    const res = engineSlide(cells.map(k => b[k]).reverse()).reverse();
    cells.forEach((k, n) => { out[k] = res[n]; });
  }
  return out;
}
const rnd = glibcRand(12345);
for (let t = 0; t < 200000; t++) {
  const b = Array.from({ length: 16 }, () => (rnd() % 3 === 0 ? 0 : 1 + (rnd() % 12)));
  for (const d of 'ulrd') {
    const a = afterstate(b, d), ref = engineAfter(b, d);
    if (a.board.join() !== ref.join()) { check(false, `afterstate ${boardString(b)} ${d}`); break; }
    check(a.moved === (ref.join() !== b.join()), `moved flag ${boardString(b)} ${d}`);
  }
  if (failures > 5) break;
}
console.log('afterstate vs engine move table: 200,000 random boards x 4 directions');

console.log(failures ? `${failures} FAILURE(S)` : 'move table tests passed');
process.exit(failures ? 1 : 0);
