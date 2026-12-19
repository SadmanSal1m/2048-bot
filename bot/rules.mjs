// 2048 rules model shared by the browser bridge and the offline tester.
// A board is an array of 16 ranks (0 = empty, r = tile 2^r), row-major: index = 4 * row + col, row 0 at the top.
// This is the same layout as the engine's "GET /move?board=" string and as the page's board[y][x].

export const N = 4;
export const RANK_CH = '0123456789ABCDEFG';   // the engine reads 0-9 then A-G, so G (65536) is the largest tile it accepts
export const MAX_ENGINE_RANK = 16;
export const DIRS = ['u', 'l', 'r', 'd'];      // the engine's move order: up, left, right, down

// Cells of line i, ordered from the edge the tiles slide toward.
const LINE = {
  u: i => [0, 1, 2, 3].map(r => 4 * r + i),
  d: i => [3, 2, 1, 0].map(r => 4 * r + i),
  l: i => [0, 1, 2, 3].map(c => 4 * i + c),
  r: i => [3, 2, 1, 0].map(c => 4 * i + c),
};

// Standard 2048 slide of one line (leading edge first): each tile merges at most once.
export function slide(line) {
  const t = line.filter(Boolean), out = [];
  let gained = 0;
  for (let i = 0; i < t.length; i++) {
    if (i + 1 < t.length && t[i] === t[i + 1]) { out.push(t[i] + 1); gained += 2 ** (t[i] + 1); i++; }
    else out.push(t[i]);
  }
  while (out.length < N) out.push(0);
  return { out, gained };
}

// The board after a move, before the new tile appears.
export function afterstate(ranks, dir) {
  if (!LINE[dir]) throw new Error(`bad direction ${dir}`);
  const board = ranks.slice();
  let gained = 0;
  for (let i = 0; i < N; i++) {
    const cells = LINE[dir](i);
    const s = slide(cells.map(k => ranks[k]));
    s.out.forEach((v, n) => { board[cells[n]] = v; });
    gained += s.gained;
  }
  const moved = board.some((v, k) => v !== ranks[k]);
  return { board, moved, gained };
}

export const legalMoves = ranks => DIRS.filter(d => afterstate(ranks, d).moved);

// Score identity: every tile 2^r (r >= 2) was built from merges worth 2^r * (r - 1) in total,
// minus 4 for every 4 that spawned directly. So score = sum(2^r * (r - 1)) - 4 * spawned fours.
export const tileSum = ranks => ranks.reduce((t, r) => t + (r ? 2 ** r * (r - 1) : 0), 0);

export const boardString = ranks => ranks.map(r => RANK_CH[r]).join('');
export const rankOf = value => (value ? Math.round(Math.log2(value)) : 0);
export const topTile = ranks => 2 ** Math.max(...ranks);

// If `next` is `before` after `dir` plus exactly one new 2 or 4 in an empty cell, returns 1 or 2 (the new rank).
// Otherwise returns 0: the page and the model disagree.
export function spawnedRank(before, dir, next) {
  const { board } = afterstate(before, dir);
  let diff = -1;
  for (let k = 0; k < 16; k++) {
    if (board[k] === next[k]) continue;
    if (diff >= 0) return 0;          // more than one cell differs
    diff = k;
  }
  if (diff < 0 || board[diff] !== 0) return 0;
  return next[diff] === 1 || next[diff] === 2 ? next[diff] : 0;
}

// The engine's batch-mode spawn rule, for offline games: an empty cell in row-major order,
// rand() % empties, then rand() % 10 == 0 gives a 4. With glibc rand() this reproduces the published games.
export function spawnLikeEngine(ranks, rnd) {
  const empties = [];
  for (let k = 0; k < 16; k++) if (!ranks[k]) empties.push(k);
  if (!empties.length) return 0;
  const cell = empties[rnd() % empties.length];
  const four = rnd() % 10 === 0;
  ranks[cell] = four ? 2 : 1;
  return four ? 2 : 1;
}

// The algorithm behind glibc's rand()/srand() (TYPE_3), written to give the same numbers: Park-Miller seeding by
// Schrage's method, 310 discarded outputs, then lag-31 additive feedback.
export function glibcRand(seed) {
  const r = new Int32Array(31);
  seed >>>= 0;
  r[0] = seed === 0 ? 1 : (seed | 0);
  let word = r[0];
  for (let i = 1; i < 31; i++) {
    const hi = Math.trunc(word / 127773), lo = word % 127773;
    word = 16807 * lo - 2836 * hi;
    if (word < 0) word += 2147483647;
    r[i] = word;
  }
  let f = 3, b = 0;
  const next = () => {
    r[f] = (r[f] + r[b]) | 0;
    const out = (r[f] >>> 0) >>> 1;
    f++; b++;
    if (f >= 31) f = 0; else if (b >= 31) b = 0;
    return out;
  };
  for (let k = 0; k < 310; k++) next();
  return next;
}
