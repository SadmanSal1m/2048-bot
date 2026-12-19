// Tests a built engine (engine/build.mjs). Each run starts its own engine and always stops it.
//
//   node engine/test-engine.mjs [--exe PATH] [--port 20490] [--depth 8]
//       Smoke test, about 5 s: four boards with one legal move each, a game-over board, /reset,
//       a second connection, loopback-only binding, and a second engine refused on the same port.
//   node engine/test-engine.mjs --watchdog [--exe PATH] [--port 20490]
//       A helper process starts the engine with -W and a stdin pipe, then the helper is killed.
//       The engine must exit within 5 s by itself.
//   node engine/test-engine.mjs --replay 2001 --depth 3 [--exe PATH] [--port 20490]
//       Smoke test, then plays the author's published test game for that seed through the server,
//       with glibc rand() spawns exactly like the engine's batch mode, and compares moves, score,
//       top tile and final board with engine/upstream/outputs/2048b.d<depth> (depth 3 or 8).
//       Needs ~28 GB of free RAM. Depth 3 takes about 10 minutes, depth 8 about 17.
//
// --exe defaults to dist/2048-engine.exe (dist/2048-engine on Linux). The engine runs at
// below-normal priority. Exit code 0 means every check passed.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { takeLock } from '../bot/lock.mjs';
import { afterstate, boardString, glibcRand, legalMoves, rankOf, spawnLikeEngine, tileSum, topTile } from '../bot/rules.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);
const isWindows = process.platform === 'win32';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const arg = (name, def) => {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
};
const flag = name => process.argv.includes('--' + name);
const log = (type, data = {}) => console.log(JSON.stringify({ type, ...data }));

const exe = path.resolve(arg('exe', path.join(REPO, 'dist', isWindows ? '2048-engine.exe' : '2048-engine')));
const port = +arg('port', 20490);           // the bot uses 20480 and the old tester 20481
const depth = +arg('depth', 8);
const replaySeed = arg('replay', null);
const minFreeGB = +arg('min-free-gb', 30);   // a full engine peaked at ~27.4 GB on Linux

// ---------------------------------------------------------------- engine process and HTTP client

function canConnect(p, host = '127.0.0.1') {
  return new Promise(resolve => {
    const s = net.connect(p, host);
    s.setTimeout(2000, () => { s.destroy(); resolve(false); });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const running = new Set();   // engines this script started; killed on any exit
process.on('exit', () => { for (const child of running) try { child.kill(); } catch {} });
process.on('SIGINT', () => process.exit(130));

// Starts the engine with -W and a stdin pipe (closing the pipe ends it), at below-normal priority.
// stdout is discarded: nothing reads it, and a full pipe would block the engine.
async function startEngine(p, d) {
  if (await canConnect(p)) throw new Error(`something already listens on 127.0.0.1:${p}; choose another --port`);
  const child = spawn(exe, ['-W', '-S', String(p), '-d', String(d)], {
    cwd: path.dirname(exe), stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true,
  });
  const proc = { child, pid: child.pid, stderr: '', exited: false, code: null };
  running.add(child);
  child.stdin.on('error', () => {});
  child.stderr.on('data', d2 => { proc.stderr = (proc.stderr + d2).slice(-4000); });
  child.on('error', e => { proc.exited = true; proc.stderr += e.message; running.delete(child); });
  child.on('exit', code => { proc.exited = true; proc.code = code; running.delete(child); });
  if (child.pid) try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
  for (let i = 0; i < 300; i++) {                     // up to 60 s
    if (proc.exited) throw new Error(`the engine exited during start-up (code ${proc.code}): ${proc.stderr.trim()}`);
    if (await canConnect(p)) return proc;
    await sleep(200);
  }
  throw new Error('the engine did not listen within 60 s');
}

async function waitExit(proc, ms) {
  for (let t = 0; t < ms && !proc.exited; t += 50) await sleep(50);
  return proc.exited;
}

// Closes the engine's stdin, which the -W watchdog turns into an exit; kills it only if that fails.
async function stopEngine(proc) {
  const t0 = performance.now();
  try { proc.child.stdin.end(); } catch {}
  let byWatchdog = await waitExit(proc, 10000);
  if (!byWatchdog) { try { proc.child.kill(); } catch {} await waitExit(proc, 5000); }
  return { byWatchdog, ms: Math.round(performance.now() - t0) };
}

// One persistent connection, one request at a time. The engine's replies use bare LF line ends,
// which Node's http module rejects, so the reply is parsed by hand.
class Client {
  static connect(p) {
    return new Promise((resolve, reject) => {
      const c = new Client();
      c.sock = net.connect(p, '127.0.0.1');
      c.sock.setNoDelay(true);
      c.buf = Buffer.alloc(0);
      c.waiter = null;
      c.sock.once('connect', () => resolve(c));
      c.sock.once('error', reject);
      c.sock.on('data', d => c.onData(d));
      c.sock.on('error', e => c.fail(e));
      c.sock.on('close', () => c.fail(new Error('the engine closed the connection')));
    });
  }

  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    const s = this.buf.toString('latin1');
    const end = s.indexOf('\n\n');
    if (end < 0) return;
    const len = +(/content-length:\s*(\d+)/i.exec(s.slice(0, end))?.[1] ?? 0);
    if (s.length < end + 2 + len) return;
    this.buf = this.buf.subarray(end + 2 + len);
    const w = this.waiter; this.waiter = null;
    w?.resolve(s.slice(end + 2, end + 2 + len));
  }

  fail(e) { const w = this.waiter; this.waiter = null; w?.reject(e); }

  request(urlPath, maxMs = 60 * 60000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error(`no reply to ${urlPath} in ${maxMs / 1000} s`)), maxMs);
      this.waiter = {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); },
      };
      this.sock.write(`GET ${urlPath} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
    });
  }

  close() { this.sock.destroy(); }
}

// ---------------------------------------------------------------- memory of the engine process

// Working set (RAM in use) in MB. On Windows this is tasklist's "Mem Usage" (about 0.1 s per call).
function memoryMB(pid) {
  try {
    if (isWindows) {
      const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
      const cells = out.trim().split('","');
      if (cells.length < 5) return null;
      return Math.round(+cells[4].replace(/\D/g, '') / 1024);
    }
    const m = /VmRSS:\s+(\d+) kB/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m ? Math.round(+m[1] / 1024) : null;
  } catch { return null; }
}

// Peak figures kept by the system for the process (call it while the process still runs).
function peakMemory(pid) {
  try {
    if (isWindows) {
      const ps = `$p = Get-Process -Id ${pid}; '{0} {1} {2}' -f $p.PeakWorkingSet64, $p.PeakPagedMemorySize64, $p.PrivateMemorySize64`;
      const [ws, commit, priv] = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }).trim().split(' ').map(Number);
      const mb = b => Math.round(b / 2 ** 20);
      return { peakWorkingSetMB: mb(ws), peakPrivateMB: mb(commit), privateNowMB: mb(priv) };
    }
    const s = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const kb = k => Math.round(+(new RegExp(`${k}:\\s+(\\d+) kB`).exec(s)?.[1] ?? 0) / 1024);
    return { peakWorkingSetMB: kb('VmHWM'), peakVirtualMB: kb('VmPeak') };
  } catch (e) { return { error: e.message }; }
}

// ---------------------------------------------------------------- checks

const results = [];
function check(name, ok, detail = {}) {
  results.push({ name, ok });
  log(ok ? 'pass' : 'FAIL', { check: name, ...detail });
  return ok;
}

// Boards (row-major, 0-9A-G ranks) with exactly one legal move, and the move.
const ONE_MOVE = [['1000200010002000', 'r'], ['0001000200010002', 'l'], ['1212000000000000', 'd'], ['0000000000001212', 'u']];
const GAME_OVER = '1212212112122121';   // full board, no merges: the engine must answer g

async function smokeTest(proc) {
  const client = await Client.connect(port);
  try {
    for (const [board, want] of ONE_MOVE) {
      const ranks = [...board].map(ch => parseInt(ch, 17));
      const legal = legalMoves(ranks);
      if (legal.length !== 1 || legal[0] !== want) throw new Error(`test table is wrong for ${board}: legal ${legal}`);
      const got = await client.request(`/move?board=${board}`, 60000);
      check(`one legal move ${board} -> ${want}`, got === want, { got });
    }
    check('/reset answers ok', (await client.request('/reset', 60000)) === 'ok');
  } finally { client.close(); }

  const second = await Client.connect(port);
  try {
    const got = await second.request(`/move?board=${GAME_OVER}`, 60000);
    check('second connection, game-over board -> g', got === 'g', { got });
  } finally { second.close(); }

  // P1: the server must not be reachable on the machine's network addresses.
  const lan = Object.values(os.networkInterfaces()).flat().find(a => a && a.family === 'IPv4' && !a.internal);
  if (lan) check("not reachable on the machine's network address", !(await canConnect(port, lan.address)));
  else log('skip', { check: 'loopback only', reason: 'no network address' });

  // A second engine on the same port must fail to bind (on Windows, SO_REUSEADDR would allow it).
  const dup = spawn(exe, ['-W', '-S', String(port), '-d', '1'], { cwd: path.dirname(exe), stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  running.add(dup);
  let dupErr = '';
  dup.stderr.on('data', d => { dupErr += d; });
  const dupCode = await new Promise(resolve => {
    const t = setTimeout(() => resolve('still running after 20 s'), 20000);
    dup.on('exit', code => { clearTimeout(t); resolve(code); });
  });
  running.delete(dup);
  try { dup.kill(); } catch {}
  check('second engine on the same port is refused', dupCode !== 0 && /bind/i.test(dupErr), { exitCode: dupCode, stderr: dupErr.trim().slice(0, 120) });
  check('first engine still serves after that', (await canConnect(port)) && !proc.exited);
}

async function watchdogTest() {
  if (await canConnect(port)) throw new Error(`something already listens on 127.0.0.1:${port}; choose another --port`);
  // The helper plays the bot: it starts the engine with -W and a stdin pipe, then waits.
  const helperCode = [
    "const { spawn } = require('node:child_process');",
    "const c = spawn(process.argv[1], ['-W', '-S', process.argv[2], '-d', '2'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });",
    "process.stdout.write(c.pid + '\\n');",
    'setInterval(() => {}, 1e9);',
  ].join('\n');
  const helper = spawn(process.execPath, ['-e', helperCode, exe, String(port)], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  running.add(helper);
  const enginePid = await new Promise((resolve, reject) => {
    let out = '';
    helper.stdout.on('data', d => { out += d; if (out.includes('\n')) resolve(+out.trim()); });
    helper.on('exit', () => reject(new Error('the helper exited early')));
  });
  for (let i = 0; i < 150 && !(await canConnect(port)); i++) await sleep(200);
  const client = await Client.connect(port);
  const got = await client.request(`/move?board=${ONE_MOVE[0][0]}`, 60000);
  client.close();
  check('engine started by the helper answers', got === ONE_MOVE[0][1], { enginePid, got });

  helper.kill('SIGKILL');                                   // TerminateProcess on Windows
  running.delete(helper);
  const t0 = performance.now();
  while (isAlive(enginePid) && performance.now() - t0 < 10000) await sleep(50);
  const goneMs = Math.round(performance.now() - t0);
  const gone = !isAlive(enginePid);
  if (!gone) try { process.kill(enginePid); } catch {}
  check('engine exits by itself after its parent is killed', gone && goneMs <= 5000, { goneMs: gone ? goneMs : null });
  check('port is free again', !(await canConnect(port)));
}

// The published games: for each seed, moves, score, top tile and final board (row-major ranks).
function publishedGames(d) {
  const file = path.join(HERE, 'upstream', 'outputs', `2048b.d${d}`);
  if (!fs.existsSync(file)) throw new Error(`no published games for depth ${d} (${file})`);
  const games = new Map();
  let rows = [], last = null;
  for (let line of fs.readFileSync(file, 'latin1').split('\n')) {
    line = line.slice(line.lastIndexOf('\r') + 1);            // progress output ends in \r
    let m;
    if (line.startsWith('|')) {
      rows.push(line.split('|').slice(1, -1).map(cell => rankOf(+cell.replace(/[<>\s]/g, ''))));
    } else if ((m = /^score (\d+) max (\d+)/.exec(line))) {
      last = { score: +m[1], max: +m[2], board: rows.slice(-4).flat() };
      rows = [];
    } else if ((m = /^game# (\d+) moves (\d+)/.exec(line)) && last) {
      games.set(+m[1], { moves: +m[2], ...last });
      last = null;
    }
  }
  return games;
}

const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(2) : null;
};

async function replay(proc, seed) {
  const want = publishedGames(depth).get(seed);
  if (!want) throw new Error(`seed ${seed} is not in 2048b.d${depth}`);
  const client = await Client.connect(port);
  let peakSampledMB = 0, current = { moves: 0, waitingSince: performance.now() };
  const t0 = performance.now();
  // Samples memory every 15 s, also while one long request builds tables.
  const sampler = setInterval(() => {
    const mb = memoryMB(proc.pid);
    if (mb) peakSampledMB = Math.max(peakSampledMB, mb);
    const waitedS = (performance.now() - current.waitingSince) / 1000;
    if (waitedS > 30 || Math.round((performance.now() - t0) / 15000) % 4 === 0) {
      log('progress', { moves: current.moves, minutes: +((performance.now() - t0) / 60000).toFixed(1), engineMB: mb, waitingOnMoveS: Math.round(waitedS) });
    }
  }, 15000);

  const ms = [], doneAt = [];
  const b = new Array(16).fill(0);
  let fours = 0, score = 0, moves = 0, status = 'game over';
  try {
    if ((await client.request('/reset', 60000)) !== 'ok') throw new Error('/reset failed');
    const rnd = glibcRand(seed);
    fours += spawnLikeEngine(b, rnd) === 2;
    fours += spawnLikeEngine(b, rnd) === 2;
    for (;;) {
      current = { moves, waitingSince: performance.now() };
      const t = performance.now();
      const dir = await client.request(`/move?board=${boardString(b)}`);
      ms.push(performance.now() - t);
      doneAt.push(performance.now());
      if (dir === 'g') { if (legalMoves(b).length) status = 'engine said game over early'; break; }
      const r = afterstate(b, dir);
      if (!r.moved) { status = `illegal move ${dir} at move ${moves}`; break; }
      for (let k = 0; k < 16; k++) b[k] = r.board[k];
      score += r.gained;
      moves++;
      fours += spawnLikeEngine(b, rnd) === 2;
    }
  } finally {
    clearInterval(sampler);
    client.close();
  }
  const minutes = (performance.now() - t0) / 60000;
  const peak = peakMemory(proc.pid);

  // Speed once the tables are built: every move after the slowest one (the table build).
  const slowest = ms.indexOf(Math.max(...ms));
  const after = ms.slice(slowest + 1);
  const afterWallS = (doneAt[doneAt.length - 1] - doneAt[slowest]) / 1000;
  const speed = {
    tableBuildMove: slowest, tableBuildS: +(ms[slowest] / 1000).toFixed(1),
    movesAfter: after.length, movesPerS: +(after.length / afterWallS).toFixed(1),
    medianMs: pct(after, 0.5), p95Ms: pct(after, 0.95), p99Ms: pct(after, 0.99), maxMs: pct(after, 1),
  };
  const got = { moves, score, top: topTile(b), board: boardString(b) };
  const pub = { moves: want.moves, score: want.score, top: want.max, board: boardString(want.board) };
  log('replay', { seed, depth, status, got, published: pub, minutes: +minutes.toFixed(1), speed, peakSampledMB, ...peak });
  check('score identity (score = tile sum - 4 x spawned fours)', tileSum(b) - 4 * fours === score);
  check('game ended normally', status === 'game over', { status });
  const identical = got.moves === pub.moves && got.score === pub.score && got.top === pub.top && got.board === pub.board;
  check(`replay seed ${seed} depth ${depth}: ${identical ? 'IDENTICAL' : 'DIFFERENT'} to the published game`, identical, { got, published: pub });
  return { seed, depth, identical, got, published: pub, minutes: +minutes.toFixed(1), speed, peakSampledMB, ...peak };
}

// ---------------------------------------------------------------- main

async function main() {
  if (!fs.existsSync(exe)) throw new Error(`no engine at ${exe}; build it with: node engine/build.mjs`);
  log('engine', { exe, bytes: fs.statSync(exe).size, port, depth });

  if (flag('watchdog')) { await watchdogTest(); return; }

  let releaseLocks = () => {};
  if (replaySeed) {
    // One full engine at a time: it needs ~28 GB. The same lock files as the bot.
    const freeGB = os.freemem() / 2 ** 30;
    if (freeGB < minFreeGB) throw new Error(`only ${freeGB.toFixed(1)} GB of RAM is free; the replay needs about ${minFreeGB} GB (--min-free-gb)`);
    // The bot run from source locks bot/runs, the packaged bot dist/runs. If the second lock is
    // taken, the first is given back before the error is reported.
    const releases = [];
    releaseLocks = () => releases.splice(0).forEach(r => r());
    try {
      for (const f of [path.join(REPO, 'bot', 'runs', 'bot.lock'), path.join(REPO, 'dist', 'runs', 'bot.lock')]) releases.push(takeLock(f));
    } catch (e) {
      releaseLocks();
      throw e;
    }
  }
  try {
    await runEngineTests();
  } finally {
    releaseLocks();
  }
}

async function runEngineTests() {
  const freeBeforeGB = os.freemem() / 2 ** 30;
  const proc = await startEngine(port, depth);
  log('started', { pid: proc.pid, engineMB: memoryMB(proc.pid) });
  let record = null;
  try {
    await smokeTest(proc);
    if (replaySeed) record = await replay(proc, +replaySeed);
  } finally {
    const stop = await stopEngine(proc);
    check('engine exits when its stdin closes (-W)', stop.byWatchdog, stop);
    await sleep(2000);
    const freeAfterGB = os.freemem() / 2 ** 30;
    log('memory', { freeBeforeGB: +freeBeforeGB.toFixed(1), freeAfterGB: +freeAfterGB.toFixed(1), engineAlive: isAlive(proc.pid) });
    check('no engine process left', !isAlive(proc.pid));
    // P6: the engine never writes table files.
    const tables = fs.readdirSync(path.dirname(exe)).filter(f => /^(tuple|snake)_moves\./.test(f));
    check('no table files written', tables.length === 0, { tables });
    if (record) {
      fs.mkdirSync(path.join(HERE, 'build'), { recursive: true });
      fs.appendFileSync(path.join(HERE, 'build', 'test-results.jsonl'), JSON.stringify({ when: new Date().toISOString(), exe: path.relative(REPO, exe), ...record, stop }) + '\n');
    }
  }
}

try {
  await main();
} catch (e) {
  check('test ran', false, { error: e.message });
}
const failed = results.filter(r => !r.ok);
console.log(failed.length ? `FAILED: ${failed.map(r => r.name).join('; ')}` : `ALL ${results.length} CHECKS PASSED`);
process.exitCode = failed.length ? 1 : 0;
