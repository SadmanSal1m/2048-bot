// Offline tester: plays the engine's published test games without a browser and compares them,
// move count and score, with the author's published results (engine/upstream/outputs/2048b.d<depth>).
// The spawns use glibc rand() exactly as the engine's batch mode does, so a correct setup reproduces
// the published games exactly. It starts a full engine: ~27 GB of RAM, and the first move of a session
// takes about 10 minutes while the engine builds its tables.
//
//   node sim.mjs --depth 3 --seeds 2001-2003            starts its own engine (2048-engine.exe), stops it at the end
//   node sim.mjs --depth 3 --seeds 2001 --attach 8080   uses an idle engine that is already running with the same -d
//   node sim.mjs --engine wsl --depth 3 --seeds 2001    the Linux build inside WSL Ubuntu (~/bot2048/2048-ai)
//   (never attach to the live bot's engine: /reset would clear its cache and its moves would interleave)
//
// Options: --depth N (3)  --seeds A or A-B (2001)  --engine native|wsl|PATH (native: 2048-engine.exe, found by
//          paths.mjs)  --attach PORT  --help
// engine/test-engine.mjs --replay checks one seed more closely (final board, peak memory, the -W watchdog).
import fs from 'node:fs';
import path from 'node:path';
import { Engine, ENGINE_DIR, wslSh } from './engine.mjs';
import { takeLock } from './lock.mjs';
import { RUNS, SRC_DIR, findEngineExe } from './paths.mjs';
import { afterstate, legalMoves, boardString, tileSum, topTile, spawnLikeEngine, glibcRand } from './rules.mjs';

const OUTPUTS = path.join(SRC_DIR, '..', 'engine', 'upstream', 'outputs');
const HELP = `Offline tester: replays the engine author's published games through the engine, no browser.

  node bot/sim.mjs [--depth 3] [--seeds 2001 | 2001-2003] [--engine native|wsl|PATH] [--attach PORT]

  --depth N       engine search depth (default 3); needs engine/upstream/outputs/2048b.d<N> (3 and 8 exist)
  --seeds A[-B]   published game numbers to replay (default 2001; the files hold 2001-3000)
  --engine X      native (default): 2048-engine.exe from dist/ or engine/build/; PATH: that program;
                  wsl: the Linux build in WSL Ubuntu (${ENGINE_DIR}), with the published games read from there
  --attach PORT   use an idle engine already listening on PORT with the same depth (never the live bot's)

Needs ~27 GB of free RAM. Results go to bot/runs/sim-results.jsonl.`;

// Every option takes a value; anything unknown or incomplete is an error before anything starts.
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0); }
const fail = msg => { console.error(`${msg} (see --help)`); process.exit(2); };
for (let i = 0; i < argv.length; i += 2) {
  if (!['--depth', '--seeds', '--engine', '--attach'].includes(argv[i])) fail(`unknown argument "${argv[i]}"`);
  if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) fail(`${argv[i]} needs a value`);
}
const arg = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : def; };
const depth = Number(arg('depth', '3'));
if (!Number.isInteger(depth) || depth < 1) fail(`--depth wants a whole number of at least 1, not "${arg('depth')}"`);
const sm = /^(\d+)(?:-(\d+))?$/.exec(arg('seeds', '2001'));
if (!sm || +(sm[2] ?? sm[1]) < +sm[1]) fail(`--seeds wants A or A-B with A <= B, not "${arg('seeds')}"`);
const [a, z] = [+sm[1], +(sm[2] ?? sm[1])];
const seeds = Array.from({ length: z - a + 1 }, (_, i) => a + i);
const attach = arg('attach', null);
if (attach !== null && !(Number.isInteger(+attach) && +attach >= 1 && +attach <= 65535)) fail(`--attach wants a port number, not "${attach}"`);
const engineOpt = arg('engine', 'native');
const backend = engineOpt === 'wsl' ? 'wsl' : 'native';
let exe = null;
try { if (backend === 'native' && !attach) exe = findEngineExe(engineOpt === 'native' ? null : engineOpt); }
catch (e) { console.error(`Cannot start: ${e.message}`); process.exit(2); }
const pct = (xs, p) => { const s = [...xs].sort((x, y) => x - y); return s.length ? +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(1) : null; };

// The native route reads the copy vendored in engine/upstream; the WSL route its own checkout's copy, as before.
function published(d) {
  const file = path.join(OUTPUTS, `2048b.d${d}`);
  if (backend === 'native' && !fs.existsSync(file)) throw new Error(`no published games for depth ${d} (engine/upstream/outputs has 2048b.d3 and 2048b.d8)`);
  const text = backend === 'wsl' ? wslSh(`cat ${ENGINE_DIR}/outputs/2048b.d${d}`, 60000) : fs.readFileSync(file, 'latin1');
  const games = new Map(); let score = null, max = null;
  for (const line of text.split('\n')) {
    let m;
    if ((m = /^score (\d+) max (\d+)/.exec(line))) { score = +m[1]; max = +m[2]; }
    else if ((m = /^game# (\d+) moves (\d+)/.exec(line))) games.set(+m[1], { moves: +m[2], score, max });
  }
  return games;
}

const log = (type, data = {}) => console.log(JSON.stringify({ type, ...data }));
const RESULTS = path.join(RUNS, 'sim-results.jsonl');
let ref;
try { ref = published(depth); } catch (e) { console.error(`Cannot start: ${e.message}`); process.exit(2); }
fs.mkdirSync(RUNS, { recursive: true });
const releaseLock = attach ? () => {} : takeLock(path.join(RUNS, 'bot.lock'));
// 20481: never collides with the bot's 20480 or test-engine.mjs's 20490.
const engine = new Engine({ port: attach ? +attach : 20481, depth, log, backend, exe });
log('start', { engine: backend, exe, attach: attach ? +attach : null, depth, seeds: `${a}-${z}` });
if (attach) await engine.connect(); else await engine.start();
// Only stop an engine this script started; an attached one belongs to someone else.
const release = async () => { if (attach) engine.sock?.destroy(); else await engine.stop(); releaseLock(); };
process.on('SIGINT', async () => { await release(); process.exit(130); });

const results = [];
try {
  for (const seed of seeds) {
    await engine.reset();
    const rnd = glibcRand(seed);
    const b = new Array(16).fill(0);
    let fours = 0, score = 0, moves = 0, status = 'gameover';
    fours += spawnLikeEngine(b, rnd) === 2; fours += spawnLikeEngine(b, rnd) === 2;
    const ms = []; const t0 = performance.now(); let lastLog = t0;
    for (;;) {
      const t = performance.now();
      const dir = await engine.move(boardString(b));
      ms.push(performance.now() - t);
      if (dir === 'g') { if (legalMoves(b).length) status = 'engine-said-game-over-early'; break; }
      const r = afterstate(b, dir);
      if (!r.moved) { status = `illegal-move-${dir}-at-${moves}`; break; }
      for (let k = 0; k < 16; k++) b[k] = r.board[k];
      score += r.gained; moves++;
      fours += spawnLikeEngine(b, rnd) === 2;
      if (performance.now() - lastLog > 60000) { lastLog = performance.now(); log('progress', { seed, moves, score, top: topTile(b), rssMB: engine.rssMB(), movesPerS: +(moves / ((lastLog - t0) / 1000)).toFixed(1) }); }
    }
    const secs = (performance.now() - t0) / 1000;
    if (tileSum(b) - 4 * fours !== score) status += ' SCORE-IDENTITY-MISMATCH';
    const want = ref.get(seed);
    const match = want ? (want.moves === moves && want.score === score ? 'IDENTICAL' : `DIFFERENT (published ${want.moves} moves, ${want.score})`) : 'no published game';
    const res = { seed, depth, engine: backend, moves, score, top: topTile(b), status, published: match, minutes: +(secs / 60).toFixed(1), movesPerS: +(moves / secs).toFixed(1),
      msPerMove: { p50: pct(ms, 0.5), p95: pct(ms, 0.95), p99: pct(ms, 0.99), max: pct(ms, 1) }, movesOver1s: ms.filter(x => x > 1000).length, rssMB: engine.rssMB() };
    log('game', res); results.push(res);
    fs.appendFileSync(RESULTS, JSON.stringify({ when: new Date().toISOString(), ...res }) + '\n');   // saved at once
  }
} finally {
  await release();
}
