// 2048 bot launcher: the entry point of 2048-bot.exe, and of `node bot/main.mjs` from source.
//
//   no options, in a console   a short menu (which site, how many games, window or not), then it plays
//   bot options                exactly like `node bridge.mjs` with those options
//   --both [options]           play2048.co and 2048game.com side by side, sharing one engine (menu option 4)
//   --menu [options]           the menu, with the given options added for the bot (used for testing)
//   --help, --version
//
// The menu and --both run each bot as a child process of this program, without a console of its own, and pass
// its output through. Ctrl+C reaches only this launcher, which asks each bot to stop through its stdin, so a
// bot always shuts down in order: its game is recorded and its engine stopped, which frees the engine's RAM.
// (If the engine shared the console, Ctrl+C would end it under a bot that is still in the middle of a move.)
import net from 'node:net';
import readline from 'node:readline';
import { spawn, execFileSync } from 'node:child_process';
import { RUNS, PROFILE_2048GAME, selfCommand } from './paths.mjs';
import pkg from '../package.json' with { type: 'json' };

const VERSION = pkg.version;
const args = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const HELP = `2048 bot ${VERSION}: plays 2048 in Chrome; a local engine (2048-engine.exe) chooses every move.

Start it with no options (or double-click it) for a menu, or give options:

  --site play2048|classic|2048game  the game page: play2048.co, play2048.co/classic (default), 2048game.com
  --both                            play2048.co and 2048game.com side by side, sharing one engine
  --games N                         games to play (default 1; 0 = until you stop it)
  --max-minutes N                   stop after N minutes (default: no limit)
  --headless                        no Chrome window
  --depth N                         engine search depth (default 8; 2-3 is weak but fast)
  --pace N                          at most N moves per second (default 60)
  --window x,y,width,height         where the Chrome window goes
  --front                           bring the Chrome window to the front when it opens
  --keep-browser                    leave Chrome open at the end
  --no-warmup                       skip the ~10 minute warm-up (the first game pauses for it instead)
  --engine PATH|native|wsl          the engine (default: 2048-engine.exe next to this program;
                                    from source: dist\\ then engine\\build\\)
  --engine-args "..."               extra engine flags, for tests ("-T": small engine without its big tables)
  --reload-mb N                     refresh the game page when its memory passes N MB (default 400)
  --port N                          engine port (default 20480)
  --attach-engine PORT              share an engine that another bot started
  --chrome PATH                     the browser (default: Chrome; Microsoft Edge if Chrome is missing)
  --cdp N, --profile DIR            Chrome debugging port (default 9361) and profile folder
  --cdp2 N, --profile2 DIR          the same for the 2048game.com bot with --both (default 9362)
  --menu                            show the menu; other options given are added for the bot
  --version, --help

Stop: press Ctrl+C, or close the bot's Chrome window. Either ends the engine and frees its memory.
Results: ${RUNS}
  games.csv has one row per game; each <date-time> folder has a log, the moves and final screenshots.
The engine uses up to ~27 GB of RAM while it plays (it builds its tables during the ~10 minute warm-up).`;

// ---------- options for --both ----------
// The bot's options (bridge.mjs) plus the launcher's own. A mistake in them is refused before anything starts, with
// the bot's messages and its exit code 2.
const VALUE_OPTS = new Set(['site', 'depth', 'games', 'max-minutes', 'pace', 'port', 'attach-engine', 'cdp', 'profile', 'window',
  'engine', 'engine-args', 'chrome', 'cdp2', 'profile2', 'reload-mb']);
const FLAG_OPTS = new Set(['no-warmup', 'keep-browser', 'front', 'headless', 'both', 'menu']);
const usageError = message => Object.assign(new Error(message), { usage: true });
function parseOpts(list) {
  const out = [];   // [name, value|null] in order
  for (let i = 0; i < list.length; i++) {
    const a = list[i], name = a.slice(2);
    if (!a.startsWith('--')) throw usageError(`Unexpected argument "${a}" (see --help)`);
    if (VALUE_OPTS.has(name)) {
      const v = list[i + 1];
      if (v === undefined || v.startsWith('--')) throw usageError(`${a} needs a value`);
      out.push([name, v]); i++;
    } else if (FLAG_OPTS.has(name)) out.push([name, null]);
    else throw usageError(`Unknown option ${a} (see --help)`);
  }
  return out;
}
const toArgs = opts => opts.flatMap(([n, v]) => v === null ? [`--${n}`] : [`--${n}`, v]);

// The primary screen's working area (without the taskbar), so the two windows fill it side by side.
function workArea() {
  if (process.platform === 'win32') {
    try {
      const ps = "Add-Type -AssemblyName System.Windows.Forms; $a = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; ($a.X, $a.Y, $a.Width, $a.Height) -join ','";
      const v = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 20000, windowsHide: true }).trim().split(',').map(Number);
      if (v.length === 4 && v.every(Number.isFinite) && v[2] > 200 && v[3] > 200) return v;
    } catch {}
  }
  return [0, 0, 1920, 1032];
}

function canConnect(port) {
  return new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

// ---------- child bots ----------
const bots = [];   // { label, child, code, exited }

// Starts one bot as a child process. Its output is passed through, each line prefixed with its label.
function startBot(label, botArgs) {
  const { file, args: a } = selfCommand(botArgs);
  // detached: no console of its own, so Ctrl+C in this window does not reach it (or its engine) directly.
  const child = spawn(file, a, { stdio: ['pipe', 'pipe', 'pipe'], detached: true, windowsHide: true, env: { ...process.env, BOT2048_CHILD: '1' } });
  const bot = { label, child, code: null, exited: null, asked: false };
  const prefix = label ? `[${label}] ` : '';
  const pass = (stream, out) => {
    let rest = '';
    stream.setEncoding('utf8');
    stream.on('data', d => { const lines = (rest + d).split(/\r?\n/); rest = lines.pop(); for (const l of lines) out.write(prefix + l + '\n'); });
    stream.on('end', () => { if (rest) out.write(prefix + rest + '\n'); });
  };
  pass(child.stdout, process.stdout); pass(child.stderr, process.stderr);
  child.stdin.on('error', () => {});
  bot.exited = new Promise(resolve => {
    child.on('error', e => { console.error(`${prefix}could not start: ${e.message}`); bot.code = 1; resolve(); });
    child.on('exit', code => { bot.code = code ?? 1; resolve(); });
  });
  bots.push(bot);
  return bot;
}
// A line to a running bot's stdin (see listenForStop).
const tell = (bot, line) => { if (bot.code === null) try { bot.child.stdin.write(line + '\n'); } catch {} };
// Asks a bot to stop, as if Ctrl+C had been pressed in its own window. A second request forces it, so it is
// only sent when forcing; asking again otherwise does nothing.
const stopBot = (bot, force = false) => {
  if (bot.code !== null || (bot.asked && !force)) return;
  bot.asked = true;
  tell(bot, 'stop');
};

let interrupts = 0, ownerTimer = null;
function onInterrupt() {
  interrupts++;
  const running = bots.filter(b => b.code === null);
  if (!running.length) return;
  if (interrupts === 1) {
    console.log('Stopping (Ctrl+C)... Press Ctrl+C again to force it.');
    // The bot sharing the engine stops first, so it is not left waiting on an engine that has gone.
    const [owner, ...others] = bots;
    others.forEach(b => stopBot(b));
    ownerTimer = setTimeout(() => stopBot(owner), others.length ? 1000 : 0);
  } else if (interrupts === 2) {
    console.log('Forcing stop.');
    clearTimeout(ownerTimer);
    // A bot asked once already gets the second stop that forces it. One not asked yet (the engine owner, within 1 s
    // of the first Ctrl+C) gets both at once.
    running.forEach(b => { if (!b.asked) stopBot(b); stopBot(b, true); });
  } else {
    running.forEach(b => { try { b.child.kill(); } catch {} });
  }
}

const exitCode = () => bots.map(b => b.code).find(c => c) ?? 0;

function handleStops() {
  process.on('SIGINT', onInterrupt);
  process.on('SIGHUP', onInterrupt);       // the console window is being closed
  // Started without a console (by a script or a test): a "stop" line on stdin does what Ctrl+C does.
  if (!process.stdin.isTTY) {
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', d => { for (const _ of d.match(/stop/g) || []) onInterrupt(); });
    process.stdin.on('error', () => {});
    process.stdin.resume();   // the menu's readline pauses stdin when it closes; a new listener alone does not restart it
  }
}

async function runOne(botArgs) {
  handleStops();
  const bot = startBot(null, botArgs);
  await bot.exited;
  return exitCode();
}

// Option 4: play2048.co on the left half of the screen owns the engine; 2048game.com on the right half shares it.
async function runBoth(opts) {
  // The first copy of a repeated option, as the bots read it (so --port means the same port to both sides).
  const get = (name, def) => { const o = opts.find(([n]) => n === name); return o ? o[1] : def; };
  // The two ports the launcher itself uses are checked here, as the bots check theirs, before anything starts.
  const portOpt = (name, def) => {
    const v = get(name, def), n = Number(v);
    if (v.trim() === '' || !Number.isInteger(n) || n < 1 || n > 65535) throw usageError(`--${name} wants a whole number from 1 to 65535, not "${v}"`);
    return v;
  };
  const port = portOpt('port', '20480'), cdp2 = portOpt('cdp2', '9362');
  const ownerOnly = new Set(['cdp', 'profile', 'port']), sharerOnly = new Set(['cdp2', 'profile2']);
  const ignored = new Set(['both', 'menu', 'site', 'window', 'attach-engine']);
  const common = opts.filter(([n]) => !ownerOnly.has(n) && !sharerOnly.has(n) && !ignored.has(n));
  for (const [n] of opts) if (ignored.has(n) && n !== 'both' && n !== 'menu') console.log(`(--${n} is set by --both itself, so it is ignored)`);

  const [x, y, w, h] = workArea(), half = Math.floor(w / 2);
  const left = `${x},${y},${half},${h}`, right = `${x + half},${y},${w - half},${h}`;
  const ownerArgs = ['--site', 'play2048', '--window', left, ...toArgs(opts.filter(([n]) => ownerOnly.has(n))), ...toArgs(common)];
  const sharerArgs = ['--site', '2048game', '--window', right, '--attach-engine', port, '--no-warmup',
    '--cdp', cdp2, '--profile', get('profile2', PROFILE_2048GAME), ...toArgs(common)];

  if (await canConnect(+port)) throw new Error(`something is already listening on port ${port} (another bot's engine?). Stop it first, or pick another --port.`);
  handleStops();
  const owner = startBot('play2048.co', ownerArgs);
  // The second bot starts once the first one's engine is listening, so it can only ever share that engine.
  let ready = false;
  for (const t0 = Date.now(); owner.code === null && !interrupts; await sleep(500)) {
    if (await canConnect(+port)) { ready = true; break; }
    if (Date.now() - t0 > 120000) { console.log('The engine did not start within 2 minutes; stopping.'); stopBot(owner); break; }
  }
  if (ready && owner.code === null && !interrupts) {
    const sharer = startBot('2048game.com', sharerArgs);
    // When the engine's owner stops, the engine goes with it: the other bot stops too, as an ordinary end (exit 0),
    // whatever it is doing just then. (The launcher's exit code is still the owner's if that one failed.)
    owner.exited.then(() => tell(sharer, 'engine-gone'));
  }
  await Promise.all(bots.map(b => b.exited));
  return exitCode();
}

// ---------- menu ----------
async function menu(extra) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => { rl.close(); process.exit(130); });
  const lines = rl[Symbol.asyncIterator]();       // buffers lines, so answers piped in ahead are not lost
  // null when the input has ended: then nothing is started.
  const ask = async q => { rl.setPrompt(q); rl.prompt(); const r = await lines.next(); return r.done ? null : r.value.trim(); };
  console.log(`2048 bot ${VERSION}\n\nWhich game?\n  1) play2048.co\n  2) play2048.co/classic (no power-ups)\n  3) 2048game.com\n  4) play2048.co and 2048game.com side by side\n`);
  let choice, games, show;
  while ((choice = await ask('Choose 1-4 [1]: ')) !== null && !['', '1', '2', '3', '4'].includes(choice)) console.log('Please type 1, 2, 3 or 4.');
  while (choice !== null && (games = await ask('How many games? [Enter = until you stop it]: ')) !== null && !/^\d*$/.test(games)) console.log('Please type a number, or just press Enter.');
  if (choice !== null && games !== null) show = await ask('Show the Chrome window? [Y/n]: ');
  rl.close();
  if (choice === null || games === null || show == null) { console.log('\nNo answer, so nothing was started.'); return 2; }
  choice = choice || '1'; games = games || '0';
  const headless = /^n/i.test(show);

  const chosen = ['--games', games, ...(headless ? ['--headless'] : []), ...extra];
  console.log(`\nStarting. To stop: press Ctrl+C here${headless ? '' : ', or close the Chrome window'}. Stopping frees the engine's memory.\n`);
  if (choice === '4') return runBoth(parseOpts(chosen));
  return runOne(['--site', { 1: 'play2048', 2: 'classic', 3: '2048game' }[choice], ...chosen]);
}

// A double-clicked program's window closes when it exits: keep the last messages readable until Enter.
async function waitForEnter() {
  if (!process.stdin.isTTY) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise(resolve => { rl.question('\nPress Enter to close this window.', resolve); rl.on('SIGINT', resolve); rl.on('close', resolve); });
  rl.close();
}

// ---------- a bot started by this launcher: stop when asked through stdin ----------
function listenForStop() {
  let asked = 0, rest = '';
  process.stdin.setEncoding('utf8');
  // Each "stop" line acts like Ctrl+C in the bot's own window: the first stops it in order, a second forces it.
  // "engine-gone" (--both): the bot that owns the shared engine has finished, so this one ends too, with exit 0.
  process.stdin.on('data', d => {
    const lines = (rest + d).split(/\r?\n/); rest = lines.pop();
    for (const l of lines.map(s => s.trim())) {
      if (l === 'stop') { asked++; process.emit('SIGINT'); }
      else if (l === 'engine-gone') process.emit('bot2048-engine-gone');
    }
  });
  // The launcher has gone (closed or killed): stop in order, once.
  process.stdin.on('end', () => { if (!asked) process.emit('SIGINT'); });
  process.stdin.on('error', () => {});
  // If the launcher has gone, its pipes are closed: writing there must not turn a stop into a crash.
  process.stdout.on('error', () => {}); process.stderr.on('error', () => {});
}

// ---------- entry ----------
async function run() {
  if (args.includes('--help') || args.includes('-h') || args.includes('/?')) { console.log(HELP); return 0; }
  if (args.includes('--version')) { console.log(VERSION); return 0; }
  if (args.includes('--menu') || (!args.length && process.stdin.isTTY)) {
    // Options given with --menu are checked before the questions, not after them.
    parseOpts(args);
    if (args.includes('--both')) throw usageError('--menu and --both do not go together (menu choice 4 is --both)');
    const code = await menu(args.filter(a => a !== '--menu'));
    await waitForEnter();
    return code;
  }
  if (!args.length) { console.log(HELP); return 2; }   // no console to show a menu in
  if (args.includes('--both')) return runBoth(parseOpts(args));
  await import('./bridge.mjs');                          // exactly like node bridge.mjs; it exits by itself
  if (process.env.BOT2048_CHILD === '1') listenForStop();
  return null;
}

run().then(code => { if (code !== null) process.exit(code); }, e => {
  const code = e.usage ? 2 : 1;   // a mistake in the options: 2, as the bot gives
  console.error(e.usage ? e.message : `Cannot start: ${e.message}`); process.exitCode = code;
  if (!args.length || args.includes('--menu')) waitForEnter().then(() => process.exit(code)); else process.exit(code);
});
