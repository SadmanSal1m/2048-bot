// 2048 bot: plays 2048 in Chrome, with the macroxue engine choosing every move.
//
//   node bridge.mjs                          one game on play2048.co/classic at depth 8
//   node bridge.mjs --site 2048game          one game on 2048game.com
//   node bridge.mjs --games 0 --headless     keep playing until Ctrl+C, with no Chrome window
//   node bridge.mjs --depth 3 --games 2      quick test games
//
// Options: --site NAME (classic; see sites.mjs)  --depth N (8)  --games N (1; 0 = no limit)  --max-minutes N (0 = no limit)
//          --pace N (60 moves/s cap)  --headless  --port N (20480, engine)  --attach-engine N (use an engine already
//          listening on port N)  --no-warmup  --cdp N (9361, Chrome debugging port)  --profile DIR  --keep-browser  --front
//          --engine native|wsl|PATH (native: 2048-engine.exe, found by paths.mjs)  --engine-args "..." (extra engine
//          flags, for tests)  --chrome PATH  --reload-mb N (400: refresh the game page when its memory passes N MB)
//
// Rules the bot keeps (research/RESEARCH.md section 7.6): standard 2048 only (no undo, no power-ups); it reads only
// the 16 tiles, score, move count and game state; every move is a real key press; it never calls the game's move or
// import functions and never reads its random numbers. The only game handlers it may call, as logged fallbacks, are
// the ones the "keep going" and "new game" buttons run, and the new-game one only after a game is over.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Engine } from './engine.mjs';
import { takeLock } from './lock.mjs';
import { SITES, onSite } from './sites.mjs';
import { MAX_ENGINE_RANK, afterstate, legalMoves, boardString, tileSum, topTile, spawnedRank, spawnLikeEngine, glibcRand } from './rules.mjs';
import { RUNS, PROFILE, BASE, findChrome, findEngineExe } from './paths.mjs';

// A missing or bad value is an error, never a silent "no limit" (+undefined is NaN, and NaN limits never trigger).
// So is an unknown option: a misspelt --max-minute would otherwise mean no time limit at all.
const VALUE_OPTS = ['site', 'depth', 'games', 'max-minutes', 'pace', 'port', 'attach-engine', 'cdp', 'profile', 'window', 'reload-mb',
  'engine', 'engine-args', 'chrome'];
const FLAG_OPTS = ['no-warmup', 'keep-browser', 'front', 'headless'];
// The user's arguments, after the program's own path: `node main.mjs|bridge.mjs ...` and 2048-bot.exe alike (the
// executable repeats its own path as the second entry). A stray word is refused too: -games 3 would otherwise be ignored.
const ARGS = process.argv.slice(2);
const HELP_HINT = /bridge\.mjs$/i.test(process.argv[1] || '') ? 'node bot/main.mjs --help' : '--help';
for (let i = 0; i < ARGS.length; i++) {
  const a = ARGS[i];
  if (!a.startsWith('--')) { console.error(`Unexpected argument "${a}" (see ${HELP_HINT})`); process.exit(2); }
  if (VALUE_OPTS.includes(a.slice(2))) i++;              // its value, whatever it looks like (checked below)
  else if (!FLAG_OPTS.includes(a.slice(2))) { console.error(`Unknown option ${a} (see ${HELP_HINT})`); process.exit(2); }
}
const arg = (name, def) => {
  const i = ARGS.indexOf('--' + name);
  if (i < 0) return def;
  const v = ARGS[i + 1];
  if (v === undefined || v.startsWith('--')) { console.error(`--${name} needs a value`); process.exit(2); }
  return v;
};
const num = (name, def, min = 0, { int = false, max = Infinity } = {}) => {
  const v = arg(name, null);
  if (v === null) return def;
  const n = Number(v);
  if (v.trim() === '' || !Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) {
    console.error(`--${name} wants ${int ? 'a whole number' : 'a number'} ${max < Infinity ? `from ${min} to ${max}` : `of at least ${min}`}, not "${v}"`); process.exit(2);
  }
  return n;
};
const PORT = { int: true, max: 65535 };
const flag = name => ARGS.includes('--' + name);
const OPT = {
  site: arg('site', 'classic'), depth: num('depth', 8, 1, { int: true }), games: num('games', 1, 0, { int: true }), maxMinutes: num('max-minutes', 0), pace: Math.min(num('pace', 60, 1), 200),
  port: num('port', 20480, 1, PORT), attachEngine: arg('attach-engine', null) === null ? null : num('attach-engine', 0, 1, PORT), cdp: num('cdp', 9361, 1, PORT), warmup: !flag('no-warmup'),
  profile: path.resolve(arg('profile', PROFILE)), keepBrowser: flag('keep-browser'), front: flag('front'), headless: flag('headless'),
  window: arg('window', '40,40,1400,1000').split(',').map(Number),     // x,y,width,height of the Chrome window
  reloadMB: num('reload-mb', 400, 10),
  engine: arg('engine', 'native'), engineArgs: (arg('engine-args', '') || '').split(/\s+/).filter(Boolean), chrome: arg('chrome', null),
};
if (OPT.window.length !== 4 || OPT.window.some(n => !Number.isFinite(n))) { console.error('--window wants x,y,width,height, for example 0,0,960,1032'); process.exit(2); }
// A headless Chrome left running would be invisible, with nothing watching it.
if (OPT.headless && OPT.keepBrowser) { console.error('--keep-browser does not go with --headless (the browser would keep running invisibly)'); process.exit(2); }
const SITE = SITES[OPT.site];
if (!SITE) { console.error(`Unknown --site "${OPT.site}". Choose one of: ${Object.keys(SITES).join(', ')}`); process.exit(2); }
const GAME_URL = SITE.url;
// Find Chrome and the engine program before anything starts, so a missing one is a clear message, not a crash.
// --engine wsl uses the engine inside WSL Ubuntu; an attached engine belongs to another bot and needs no program.
const ENGINE_BACKEND = OPT.engine === 'wsl' ? 'wsl' : 'native';
let CHROME, ENGINE_EXE = null;
try {
  CHROME = findChrome(OPT.chrome);
  if (ENGINE_BACKEND === 'native' && !OPT.attachEngine) ENGINE_EXE = findEngineExe(OPT.engine === 'native' ? null : OPT.engine);
} catch (e) { console.error(`Cannot start: ${e.message}`); process.exit(2); }
const MIN_KEY_MS = 1000 / OPT.pace;
// The whole folder the bot lives in (the project from source, the dist folder for the executable: every Chrome
// profile, all logs, the programs) must stay under 1 GB. Two bots side by side each count all of it.
const DISK_WARN_MB = 800, DISK_STOP_MB = 950;
const KEEP_SCREENSHOTS = 30;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => performance.now();
const T0 = Date.now();
const sessionEnd = OPT.maxMinutes ? T0 + OPT.maxMinutes * 60000 : Infinity;

// ---------- output ----------
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
// Two bots started in the same second (the launcher's option 4) each get their own folder: mkdir without
// "recursive" fails if the folder exists, so the second one takes the next suffix.
fs.mkdirSync(RUNS, { recursive: true });
let OUT;
for (let i = 1; ; i++) {
  OUT = path.join(RUNS, i === 1 ? stamp : `${stamp}-${i}`);
  try { fs.mkdirSync(OUT); break; } catch (e) { if (e.code !== 'EEXIST' || i > 50) throw e; }
}
const CSV = path.join(RUNS, 'games.csv');
const evlog = fs.createWriteStream(path.join(OUT, 'events.jsonl'));
// Everything goes to events.jsonl; only problems are echoed to the console (normal progress uses say()). A fatal error is
// not echoed as JSON: every fatal path prints it as a readable 'Stopped: ...' line.
const LOUD = new Set(['desync', 'recover', 'recovered', 'health-warning', 'js-dialog', 'renderer-crashed', 'engine-stderr', 'engine-exit',
  'engine-unexpected-reply', 'page-attach-failed', 'page-wrong-page', 'screenshot-failed',
  'finish-error', 'chrome-exit', 'csv-write-failed', 'disk-warning', 'route-changed', 'key-skipped', 'control-missed', 'no-reload',
  'control-error', 'background-download', 'no-reload-hidden']);
const say = text => console.log(`[${new Date().toLocaleTimeString()}] ${text}`);
const fmt = n => n.toLocaleString('en-GB');
evlog.on('error', () => {});
let logClosed = false;      // set at the very end of shutdown: a late event (Chrome's exit, say) must not write after end
function log(type, data = {}) {
  const rec = { t: +((Date.now() - T0) / 1000).toFixed(2), type, ...data };
  if (!logClosed) evlog.write(JSON.stringify(rec) + '\n');
  if (LOUD.has(type)) console.log(JSON.stringify(rec).slice(0, 400));
  if (type === 'engine-slow') say(`Engine still working on one move (${data.waitedS} s). Normal once per session while it builds its tables.`);
}

// ---------- one engine user at a time (bot or tester), and one bot per Chrome debugging port ----------
let releaseLock = () => {}, releaseCdpLock = () => {};

// ---------- shutdown: always free the engine's RAM first ----------
let engine = null, chrome = null, browserWs = null, stopping = false, chromeLaunched = false;
const withTimeout = (p, ms) => Promise.race([p, sleep(ms)]);
async function stopEngine() { try { await withTimeout(engine?.stop(), 15000); } catch {} }   // stop() only kills an engine we started
async function shutdown(code, why) {
  if (stopping) return; stopping = true;
  log('shutdown', { code, why });
  await stopEngine();
  try { if (current) await withTimeout(finishGame(current, 'stopped: ' + why), 8000); } catch (e) { log('finish-error', { e: String(e) }); }
  if (chrome && !OPT.keepBrowser) { try { await withTimeout(browserWs?.send('Browser.close'), 3000); } catch {} await sleep(1500); try { chrome?.kill(); } catch {} }
  // Downloaded AI models are not part of the bot; remove them once the Chrome that fetched them has closed
  // (closed by the bot just now, or already by the user). With --keep-browser it is still running: leave them.
  if (chromeLaunched && !OPT.keepBrowser) try { fs.rmSync(MODEL_STORE(), { recursive: true, force: true }); } catch {}
  try { const d = diskUse(); log('disk', d); } catch {}
  releaseLock(); releaseCdpLock();
  logClosed = true; evlog.end();
  setTimeout(() => process.exit(code), 300);
}
// The first Ctrl+C (or "stop" from the launcher) stops in order; a second one forces it. A stop asked for while
// the bot is already stopping on its own (time limit, engine gone) lets that finish, with its own exit code.
let interrupts = 0;
process.on('SIGINT', async () => {
  interrupts++;
  if (!stopping) { say('Stopping (Ctrl+C)...'); return shutdown(130, 'Ctrl+C'); }
  if (interrupts < 2) { say('Already stopping.'); return; }
  say('Forcing stop.'); await stopEngine();
  if (!OPT.keepBrowser) try { chrome?.kill(); } catch {}
  releaseLock(); releaseCdpLock(); process.exit(130);
});
process.on('SIGTERM', () => shutdown(143, 'SIGTERM'));
// With --both the launcher tells this bot when the bot that owns the shared engine has finished (the engine went
// with it): an ordinary end, as when an engine request finds the engine gone, even if this bot is idle just then.
process.on('bot2048-engine-gone', () => {
  if (stopping || !OPT.attachEngine) return;
  log('shared-engine-gone', { e: 'the launcher reports that the bot that started the engine has finished' });
  say('The bot that started the shared engine has finished, so this bot stops too.');
  shutdown(0, 'the shared engine stopped');
});
process.on('uncaughtException', e => { log('fatal', { e: String(e.stack || e).slice(0, 800) }); say(`Stopped: ${e.message}`); shutdown(1, e.message); });
process.on('unhandledRejection', e => { log('fatal', { e: String(e?.stack || e).slice(0, 800) }); say(`Stopped: ${e?.message}`); shutdown(1, String(e?.message)); });

// ---------- disk budget ----------
function dirSizeMB(dir) {
  let total = 0;
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); try { if (e.isDirectory()) walk(p); else total += fs.statSync(p).size; } catch {} } };
  try { walk(dir); } catch {}
  return Math.round(total / 1048576);
}
const inside = (dir, parent) => { const r = path.relative(parent, dir); return !r.startsWith('..') && !path.isAbsolute(r); };
function diskUse() {
  const folderMB = dirSizeMB(BASE), profileMB = dirSizeMB(OPT.profile), runsMB = dirSizeMB(RUNS);
  const totalMB = folderMB + (inside(OPT.profile, BASE) ? 0 : profileMB) + (inside(RUNS, BASE) ? 0 : runsMB);
  return { folder: BASE, folderMB, profileMB, runsMB, totalMB };
}
// Chrome stores downloaded on-device AI models here (~46 MB per profile) even with background networking off.
const MODEL_STORE = () => path.join(OPT.profile, 'optimization_guide_model_store');
function pruneScreenshots() {
  const shots = [];
  for (const d of fs.readdirSync(RUNS, { withFileTypes: true })) if (d.isDirectory())
    for (const f of fs.readdirSync(path.join(RUNS, d.name))) if (f.endsWith('-end.jpg')) { const p = path.join(RUNS, d.name, f); shots.push([fs.statSync(p).mtimeMs, p]); }
  shots.sort((a, b) => b[0] - a[0]);
  for (const [, p] of shots.slice(KEEP_SCREENSHOTS)) try { fs.unlinkSync(p); } catch {}
}

// ---------- CDP ----------
function cdp(url) {
  const ws = new WebSocket(url); let id = 0; const pending = new Map(); const listeners = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(`${p.method}: ${m.error.message}`)) : p.resolve(m.result); }
    else if (m.method) for (const f of listeners) f(m);
  };
  // Closing the bot's Chrome window is a normal way to stop it (exit code 0). The stop begins before the pending
  // commands fail, so their errors are part of the stop, not a fatal error. With --headless there is no window to
  // close, so a lost connection there still exits with code 1.
  ws.onclose = () => {
    if (!stopping) { say('Chrome was closed, so the bot is stopping.'); shutdown(OPT.headless ? 1 : 0, 'Chrome was closed'); }
    for (const p of pending.values()) p.reject(new Error('Chrome connection closed')); pending.clear();
  };
  return {
    ready: new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('cannot connect to Chrome')); }),
    on: f => listeners.push(f),
    // Every command fails fast on a closed socket and times out after 20 s, so nothing can hang on Chrome.
    send: (method, params = {}) => new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) return reject(new Error(`${method}: Chrome connection is closed`));
      const i = ++id;
      const timer = setTimeout(() => { if (pending.delete(i)) reject(new Error(`${method}: no answer from Chrome in 20 s`)); }, 20000);
      pending.set(i, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); }, method });
      ws.send(JSON.stringify({ id: i, method, params }));
    }),
  };
}
async function chromeVersion() { try { return await (await fetch(`http://127.0.0.1:${OPT.cdp}/json/version`)).json(); } catch { return null; } }

async function launchChrome() {
  let ver = await chromeVersion();
  if (ver) { log('chrome-attach', { browser: ver.Browser }); return ver; }
  fs.mkdirSync(OPT.profile, { recursive: true });
  try { fs.rmSync(MODEL_STORE(), { recursive: true, force: true }); } catch {}   // left by an earlier run that did not finish
  chrome = spawn(CHROME, [
    `--remote-debugging-port=${OPT.cdp}`, `--user-data-dir=${OPT.profile}`,
    ...(OPT.headless ? ['--headless=new'] : [`--window-position=${OPT.window[0]},${OPT.window[1]}`]),
    `--window-size=${OPT.window[2]},${OPT.window[3]}`, '--no-first-run', '--no-default-browser-check',
    // keep the profile small and quiet: no sync, no component updates, a 32 MB cache
    '--disable-sync', '--disable-background-networking', '--disable-component-update', '--disk-cache-size=33554432',
    // Chrome downloads ~46 MB of AI models into every profile even with the above; send those requests nowhere.
    // (The URL must be https: Chrome 159 crashes about 10 s after start when given an http one.)
    '--optimization-guide-service-get-models-url=https://127.0.0.1:9/',
    '--host-resolver-rules=MAP optimizationguide-pa.googleapis.com ~NOTFOUND',
    // keep the page running when the window is covered or minimised
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    '--disable-features=CalculateNativeWinOcclusion,MediaRouter',
    'about:blank',
  ], { stdio: 'ignore', detached: OPT.keepBrowser });   // not detached: Windows closes it with the bot, even after a crash
  chromeLaunched = true;
  if (OPT.keepBrowser) chrome.unref();
  chrome.on('exit', code => { log('chrome-exit', { code }); chrome = null; });
  for (let i = 0; i < 100 && !ver; i++) { await sleep(200); ver = await chromeVersion(); }
  if (!ver) throw new Error('Chrome did not open its debugging port');
  log('chrome-launched', { browser: ver.Browser, profile: OPT.profile });
  return ver;
}

// The site adapter's script is injected into every page load (see sites.mjs). It reports each state change; only
// tiles, score, move count, state, game id and the page path leave the page.

// pageLive: the current document is the site's game page and the adapter is attached. Keys are only sent while it
// is true. navSeq counts main-frame navigations (a site whose new-game button reloads the page needs it).
let P = null, cur = null, attachedSeq = 0, navSeq = 0, pageLive = false, attachFailed = null;
const waiters = new Set();
function waitState(pred, ms) {
  return new Promise(resolve => {
    if (cur && pred(cur)) return resolve(true);
    const f = () => { if (cur && pred(cur)) { clearTimeout(to); waiters.delete(f); resolve(true); } };
    const to = setTimeout(() => { waiters.delete(f); resolve(false); }, ms);
    waiters.add(f);
  });
}
const ev = async expression => {
  const r = await P.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return r.exceptionDetails ? null : r.result?.value;
};

async function key(k, vk, text) {
  if (!pageLive) { log('key-skipped', { key: k }); return false; }   // the loop will see the page is not live and recover
  const base = { key: k, code: k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  await P.send('Input.dispatchKeyEvent', text ? { type: 'keyDown', ...base, text, unmodifiedText: text } : { type: 'rawKeyDown', ...base });
  await P.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  return true;
}
const ARROW = { u: ['ArrowUp', 38], d: ['ArrowDown', 40], l: ['ArrowLeft', 37], r: ['ArrowRight', 39] };

// Press one of the site's buttons (see the control kinds in sites.mjs). Never by screen coordinates: ad refreshes
// can make these buttons jump thousands of pixels, and a click in the wrong place could land on an ad.
async function pressControl(c) {
  if (!pageLive) return false;
  try {
    // A fallback handler answers false when it refuses (for example a new game while the game is not over).
    if (c.how === 'js') { const v = await ev(c.js); return v !== false && v !== null; }
    // Some sites draw their win and game-over messages a frame or more after the state changes (2048game.com draws
    // them in a requestAnimationFrame callback, play2048.co keeps the button hidden until its animation starts), so
    // look for the button for up to 2 s, and for focus-enter keep trying until the focus stays on it.
    const find = `[...document.querySelectorAll(${JSON.stringify(c.sel)})].find(e => ${c.text ? `${c.text}.test(e.textContent) && ` : ''}e.getClientRects().length > 0)`;
    if (c.how === 'focus-enter') {
      const focused = await ev(`(async () => { for (let i = 0; i < 20; i++) { const b = ${find};
        if (b) { b.focus({ preventScroll: true }); if (document.activeElement === b) return true; }
        await new Promise(r => setTimeout(r, 100)); } return false; })()`);
      return !!focused && await key('Enter', 13, '\r');
    }
    if (c.how === 'click') return !!(await ev(`(async () => { let b; for (let i = 0; i < 20 && !(b = ${find}); i++) await new Promise(r => setTimeout(r, 100)); if (!b) return false; b.click(); return true; })()`));
    throw new Error(`unknown control kind ${c.how}`);
  } catch (e) {
    if (stopping) return false;
    log('control-error', { control: controlLabel(c), e: String(e?.message || e).slice(0, 200) });
    return false;
  }
}
const controlLabel = c => c.label || `${c.how === 'focus-enter' ? 'focus+Enter' : 'click'} ${c.text || c.sel}`;
// Try each control in order until `done` holds for the game state. Returns the label of the one that worked, or null.
// `still` must hold before each try (the screen the controls are for is still showing); if it does not, stop trying.
async function tryControls(list, done, ms, still) {
  for (const c of list) {
    if (!pageLive || stopping || (still && !(cur && still(cur)))) return null;
    if (await pressControl(c) && await waitState(done, c.how === 'js' ? Math.max(ms, 1500) : ms)) return controlLabel(c);
    log('control-missed', { control: controlLabel(c) });
  }
  return null;
}

// Some sites only start or restore a game in a visible window (2048game.com hooks requestAnimationFrame, which a
// minimised window never runs). Before a reload or a new game there, wait until the window is shown again.
async function pageHidden() {
  if (!SITE.needsVisible || OPT.headless || !P) return false;
  return (await withTimeout(ev('document.visibilityState').catch(() => null), 3000)) === 'hidden';
}
async function waitVisible(why) {
  let said = false;
  while (!stopping && await pageHidden()) {
    // The time limit still holds while waiting (in single-site mode this bot owns the engine and its memory).
    if (Date.now() > sessionEnd) { await shutdown(0, `time limit of ${OPT.maxMinutes} min reached`); return; }
    if (!said) { said = true; log('waiting-visible', { why }); say(`The ${SITE.name} window is minimised. Restore it to ${why}; the bot waits until then.`); }
    await sleep(2000);
  }
  if (said && !stopping) { log('visible-again', { why }); say('Window restored, carrying on.'); }
}
const pageInfo = () => ev(`({ path: location.pathname, host: location.host, vis: document.visibilityState,
  active: document.activeElement ? document.activeElement.tagName : null,
  modal: ${SITE.modalSel ? `[...document.querySelectorAll(${JSON.stringify(SITE.modalSel)})].filter(d => d.getClientRects().length > 0).map(d => (d.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 80))` : '[]'},
  consent: ${SITE.consentPresent} })`);
async function rejectConsent() {
  let r;
  // A call cut short by a stop (Chrome closing) is part of the stop, not a consent problem.
  try { r = await ev(SITE.consentReject); } catch (e) { if (!stopping) log('consent-error', { e: String(e?.message || e).slice(0, 200) }); return; }
  if (r) log('consent-rejected', { result: r });
}
// A consent dialog can make the page ignore clicks on its own buttons (2048game.com), so clear it before pressing one.
async function clearConsent() {
  try { if (await ev(SITE.consentPresent)) { await rejectConsent(); await sleep(500); } } catch {}
}
async function shot(file) {
  try { const r = await P.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 }); fs.writeFileSync(path.join(OUT, file), Buffer.from(r.data, 'base64')); pruneScreenshots(); }
  catch (e) { log('screenshot-failed', { e: String(e) }); }
}

// ---------- per-game bookkeeping ----------
let current = null, gamesFinished = 0, engineCommit = '?';
const pct = (xs, p) => { if (!xs.length) return ''; const s = [...xs].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]); };
function newGame(s, how) {
  current = { id: s.id, how, startT: now(), moves: 0, engMs: [], slow: 0, dropped: 0, recoveries: 0, keepGoing: '', peakRssMB: 0, last: s,
    movesFile: path.join(OUT, `game-${s.id}.moves`), pendingMoves: '', firstTile: {} };
  log('game-start', { id: s.id, how, mc: s.mc, sc: s.sc, top: topTile(s.b) });
}
function flushMoves(g) {
  if (!g.pendingMoves) return;
  try { fs.appendFileSync(g.movesFile, g.pendingMoves); g.pendingMoves = ''; } catch (e) { log('finish-error', { e: `moves file: ${e.message}` }); }
}
// Records a finished or interrupted game. Never throws: a locked CSV (open in Excel) must not stop the bot.
async function finishGame(g, result) {
  current = null;
  try {
    flushMoves(g);
    const live = cur && cur.id === g.id;
    const s = live ? cur : g.last;                // the game's own last state, never another game's
    const minutes = (now() - g.startT) / 60000;
    const row = {
      date: new Date().toISOString(), site: SITE.key, game_id: g.id, result, score: s.sc, top_tile: topTile(s.b), moves: s.mc, bot_moves: g.moves,
      minutes: minutes.toFixed(1), moves_per_s: (g.moves / Math.max(1e-9, minutes * 60)).toFixed(1), depth: OPT.depth, engine_commit: engineCommit,
      engine_ms_p50: pct(g.engMs, 0.5), engine_ms_p95: pct(g.engMs, 0.95), engine_ms_max: pct(g.engMs, 1), moves_over_1s: g.slow,
      dropped_keys: g.dropped, recoveries: g.recoveries, keep_going: g.keepGoing, engine_peak_ram_mb: g.peakRssMB, final_board: boardString(s.b),
    };
    log('game-end', row);
    const cell = v => /[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);   // CSV quoting
    const line = Object.values(row).map(cell).join(',') + '\n';
    try {
      if (!fs.existsSync(CSV)) fs.writeFileSync(CSV, Object.keys(row).join(',') + '\n');
      fs.appendFileSync(CSV, line);
    } catch (e) {
      log('csv-write-failed', { e: e.message });
      try { fs.appendFileSync(path.join(OUT, 'games-pending.csv'), line); } catch {}
      say(`Could not write games.csv (is it open in Excel?). This game's row was saved to ${path.join(OUT, 'games-pending.csv')}.`);
    }
    if (live && pageLive && !stopping) await shot(`game-${g.id}-end.jpg`);
    say(`Game ${result}: score ${fmt(s.sc)}, top tile ${fmt(topTile(s.b))}, ${fmt(s.mc)} moves in ${minutes.toFixed(1)} min.`);
  } catch (e) { log('finish-error', { e: String(e) }); }
}

// ---------- recovery: never press a key on a page the bot cannot see ----------
async function recover(why) {
  if (current) current.recoveries++;
  if (attachFailed) throw new Error(`the game page changed and the bot cannot read it any more (${attachFailed}); stopping`);
  const info = pageLive ? await pageInfo().catch(() => null) : null;
  log('recover', { why, pageLive, ...info });
  if (pageLive && info?.modal?.length) {        // a dialog blocks every move; Escape does not close these
    for (const c of SITE.closeModal)
      if (await pressControl(c)) { await sleep(500); if (!(await pageInfo().catch(() => null))?.modal?.length) return 'closed a dialog'; }
  }
  // Keys go to whichever frame has focus. If an ad's iframe took it, give it back to the game instead of reloading.
  if (pageLive && info?.active === 'IFRAME' && !(current?.refocused > 5)) {
    const back = await ev(`(() => { const f = document.activeElement; if (!f || f.tagName !== 'IFRAME') return false; f.blur(); window.focus(); return document.activeElement !== f; })()`);
    if (back) { if (current) current.refocused = (current.refocused || 0) + 1; return 'took focus back from an ad frame'; }
  }
  const onGame = info && SITE.hostRe.test(info.host) && SITE.paths.includes(info.path);
  await waitVisible('let the bot reload the game page');
  if (stopping) return 'stopping';
  const a0 = attachedSeq; pageLive = false;
  if (onGame) await P.send('Page.reload', {}); else await P.send('Page.navigate', { url: GAME_URL });
  for (let i = 0; i < 300 && attachedSeq === a0 && !attachFailed && !stopping; i++) await sleep(100);
  if (attachFailed) throw new Error(`the game page changed and the bot cannot read it any more (${attachFailed}); stopping`);
  if (attachedSeq === a0) throw new Error('the game did not come back within 30 s of a reload; stopping');
  return onGame ? 'reloaded the page' : `navigated back to ${SITE.name}`;
}

// ---------- main ----------
main().catch(e => {
  // Once a stop has begun (Ctrl+C, Chrome closed, a limit reached), commands still in flight fail: that is the stop.
  if (stopping) { log('stopped-while-busy', { e: String(e?.message || e).slice(0, 300) }); return; }
  // A shared engine (--attach-engine) goes when the bot that started it stops, for example at its own time limit:
  // an ordinary end for this bot too, not a failure.
  if (e?.sharedEngineGone) {
    log('shared-engine-gone', { e: String(e.message).slice(0, 300) });
    say('The shared engine has stopped (the bot that started it has probably finished, or the engine failed), so this bot stops too.');
    shutdown(0, 'the shared engine stopped'); return;
  }
  log('fatal', { e: String(e?.stack || e).slice(0, 800) });
  say(`Stopped: ${e?.message || e}`);
  shutdown(1, String(e?.message || e));
});

async function main() {
  // The engine lock stops a second engine (another ~27 GB) from starting. A bot that shares a running engine
  // (--attach-engine) starts none and never stops it, so it does not take it. Every bot takes the lock for its
  // Chrome debugging port: a second bot on the same port would attach to the first bot's Chrome and take over its tab.
  releaseCdpLock = takeLock(path.join(RUNS, `cdp-${OPT.cdp}.lock`),
    pid => `another bot (process ${pid}) is using Chrome debugging port ${OPT.cdp}; give this one its own --cdp and --profile`);
  if (!OPT.attachEngine) releaseLock = takeLock(path.join(RUNS, 'bot.lock'));
  // Never start over the disk budget.
  { const d = diskUse(); log('disk', d); if (d.totalMB > DISK_STOP_MB) throw new Error(`the bot's folder already uses ${d.totalMB} MB, over the ${DISK_STOP_MB} MB budget (${d.folder}). The bot counts everything in its folder: if that folder holds other files (Downloads, say), move the programs, README.txt and licenses into a folder of their own; otherwise delete old runs or Chrome profiles first`); }
  say(`2048 bot on ${SITE.name}: engine depth ${OPT.depth}, ${OPT.games || 'unlimited'} game(s)${OPT.headless ? ', no window' : ''}. Logs: ${OUT}`);
  log('start', { opt: OPT, node: process.version, chrome: CHROME, engineExe: ENGINE_EXE });

  engine = new Engine({ port: OPT.attachEngine ? +OPT.attachEngine : OPT.port, depth: OPT.depth, log, backend: ENGINE_BACKEND, exe: ENGINE_EXE, extraArgs: OPT.engineArgs });
  try { engineCommit = engine.commit(); } catch {}
  if (OPT.attachEngine) { say(`Connecting to the engine on port ${OPT.attachEngine}...`); await engine.attach(); }
  else { say(`Starting the engine (${engine.describe()})...`); await engine.start(); }

  // Open Chrome now, within seconds of your command, so no window appears later in the middle of something else.
  // (An engine shared with another bot may be busy building its tables for minutes, so the self-test comes after.)
  say(OPT.headless ? 'Starting Chrome with no window...' : 'Opening Chrome...');
  const ver = await launchChrome();
  browserWs = cdp(ver.webSocketDebuggerUrl); await browserWs.ready;
  const tabs = (await (await fetch(`http://127.0.0.1:${OPT.cdp}/json/list`)).json()).filter(t => t.type === 'page');
  const hostOf = u => { try { return new URL(u).hostname; } catch { return ''; } };
  const games = tabs.filter(t => SITE.hostRe.test(hostOf(t.url)));
  if (games.length > 1) throw new Error(`more than one ${SITE.name} tab is open in the bot profile; close the extras (tabs share one saved game)`);
  const target = games[0] || tabs[0];
  if (!target) throw new Error('no Chrome tab to use');
  P = cdp(target.webSocketDebuggerUrl); await P.ready;
  P.on(m => {
    if (m.method === 'Runtime.bindingCalled' && m.params.name === '__botState') { cur = JSON.parse(m.params.payload); cur.t = now(); for (const f of [...waiters]) f(); }
    else if (m.method === 'Runtime.bindingCalled' && m.params.name === '__botEvent') {
      const e = JSON.parse(m.params.payload);
      if (e.type === 'attached') { attachedSeq++; pageLive = true; }
      else if (e.type === 'attach-failed') { attachFailed = e.data; pageLive = false; }
      else if (e.type === 'wrong-page') pageLive = false;
      log('page-' + e.type, { data: e.data });
    }
    else if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId) { pageLive = false; navSeq++; }  // new document: wait for attach
    else if (m.method === 'Page.navigatedWithinDocument' && !onSite(SITE, m.params.url)) { pageLive = false; log('route-changed', { url: m.params.url }); }
    else if (m.method === 'Page.javascriptDialogOpening') { log('js-dialog', { type: m.params.type, message: m.params.message }); P.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); }
    else if (m.method === 'Inspector.targetCrashed') { pageLive = false; log('renderer-crashed'); }
  });
  await P.send('Page.enable'); await P.send('Runtime.enable'); await P.send('Inspector.enable'); await P.send('Performance.enable');
  await P.send('Runtime.addBinding', { name: '__botState' }); await P.send('Runtime.addBinding', { name: '__botEvent' });
  await P.send('Page.addScriptToEvaluateOnNewDocument', { source: SITE.init });
  await P.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (OPT.front) await P.send('Page.bringToFront');

  // Open the game before the warm-up: a page the bot cannot read is reported at once, not after 10 minutes,
  // and the board is on screen while the engine gets ready. No key is pressed until the main loop starts.
  await P.send('Page.navigate', { url: GAME_URL });
  for (let i = 0; i < 300 && !pageLive && !attachFailed && !stopping; i++) await sleep(100);
  if (attachFailed) throw new Error(`cannot read the game (${attachFailed})`);
  if (!pageLive || !cur) throw new Error('the game did not report its state within 30 s (site down, or changed)');
  say(`Game page open: state ${cur.st}, move ${fmt(cur.mc)}, score ${fmt(cur.sc)}.`);

  // Engine self-test, before any key is pressed: four boards with exactly one legal move each.
  // A wrong letter means the board or the directions are mirrored.
  for (const [board, want] of [['1000200010002000', 'r'], ['0001000200010002', 'l'], ['1212000000000000', 'd'], ['0000000000001212', 'u']]) {
    const got = await engine.move(board);
    if (got !== want) throw new Error(`engine self-test failed: ${board} gave ${got}, expected ${want}`);
  }
  await engine.reset();
  log('engine-self-test', { ok: true });

  // Warm-up: the engine builds most of its lookup tables (~25 GB of RAM, ~9 min in testing, at move 268 of the
  // published game) the first time a board reaches them. An offline practice game with the engine's own spawn rule
  // triggers that before the real game starts, so the real game plays smoothly. 1,000 moves leave a wide margin.
  if (OPT.warmup) {
    say('Warming up the engine: it builds its lookup tables in memory first (about 10 minutes, once per session). The bot starts moving after that.');
    const tw = now(), rnd = glibcRand(2001), b = new Array(16).fill(0);
    spawnLikeEngine(b, rnd); spawnLikeEngine(b, rnd);
    let n = 0;
    for (; n < 1000 && !stopping; n++) {
      const d = await engine.move(boardString(b));
      if (d === 'g') break;
      const r = afterstate(b, d);
      if (!r.moved) throw new Error(`engine chose an illegal move during warm-up (${d})`);
      r.board.forEach((v, k) => { b[k] = v; });
      spawnLikeEngine(b, rnd);
    }
    if (stopping) return;
    await engine.reset();
    log('warmup', { moves: n, minutes: +((now() - tw) / 60000).toFixed(1), rssMB: engine.rssMB() });
    say(`Engine ready after ${((now() - tw) / 60000).toFixed(1)} min of warm-up.`);
  }
  log('engine-ready', { commit: engineCommit, depth: OPT.depth, rssMB: engine.rssMB() });

  if (pageLive) { await sleep(1500); if (!stopping) await rejectConsent(); }   // if the page went away meanwhile, the loop below reloads it
  if (stopping) return;
  say(`Playing: state ${cur.st}, move ${fmt(cur.mc)}, score ${fmt(cur.sc)}.`);

  let lastKeyT = 0, lastHealth = now(), lastDiskCheck = now(), lastProgressT = now(), diskWarned = false;
  let n4 = 0, prev = null, prevDir = null, winTries = 0, reloadWanted = false, hiddenReloadSaid = false;
  let pendingReload = null;   // a planned reload whose page had not come back in 30 s: the game that comes back must match it
  const notByBot = mc => `move ${mc} was not made by the bot (were keys pressed in its game window?)`;

  // Re-derive the count of spawned 4s from the page's board and score; used at the start of a game and after any
  // recovery. The score identity must give a whole, non-negative number, or the board and score disagree.
  function resync(s) {
    const fours = (tileSum(s.b) - s.sc) / 4;
    if (!Number.isInteger(fours) || fours < 0) throw new Error(`score identity failed at move ${s.mc}: the page's board and score disagree`);
    n4 = fours; prev = null;
  }
  // The move just made landed exactly as the rules predict: afterstate + one new 2 or 4, one move later.
  // More than one move later in the same game: a key from outside landed too, while the bot's key was in flight.
  function checkLastMove(s) {
    if (!prev) return;
    const sp = s.id === prev.id && s.mc === prev.mc + 1 ? spawnedRank(prev.b, prevDir, s.b) : 0;
    if (!sp) {
      log('desync', { before: boardString(prev.b), dir: prevDir, after: boardString(s.b), mcBefore: prev.mc, mcAfter: s.mc });
      if (s.id === prev.id && s.mc > prev.mc + 1) throw new Error(notByBot(s.mc));
      throw new Error(`desync at move ${s.mc}: the page's board is not the predicted one (were keys pressed in its game window?)`);
    }
    n4 += sp === 2; prev = null;
    if (tileSum(s.b) - 4 * n4 !== s.sc) throw new Error(`score identity failed at move ${s.mc}`);
  }
  // After a planned reload the page must show exactly the game it showed before: same id, move, score and tiles.
  function checkReloaded(pre) {
    const c = cur, post = { id: c.id, mc: c.mc, sc: c.sc, b: boardString(c.b) };
    if (post.id !== pre.id || post.mc !== pre.mc || post.sc !== pre.sc || post.b !== pre.b) {
      log('desync', { reason: 'planned reload', pre, post });
      throw new Error('the page restored a different game after a planned reload');
    }
    log('reloaded', { mc: c.mc });
    resync(c);
  }

  while (!stopping) {
    if (Date.now() > sessionEnd) { await shutdown(0, `time limit of ${OPT.maxMinutes} min reached`); break; }

    // Act only on a live, attached game page.
    if (!pageLive || !SITE.paths.includes(cur.p)) {
      const action = await recover(pageLive ? `the page left the game (${cur.p})` : 'the page is not attached');
      log('recovered', { action, st: cur.st, mc: cur.mc });
      if (current && current.recoveries > 20) throw new Error('too many recoveries in one game; stopping');
      if (current && cur.id === current.id) resync(cur); else prev = null;
      continue;
    }
    const s = cur;

    // A planned reload whose page came back late (through the recovery above): it must still be the same game.
    if (pendingReload) { const pre = pendingReload; pendingReload = null; checkReloaded(pre); continue; }

    if (s.st === 'gameOver') {
      if (current && current.id === s.id) { checkLastMove(s); current.last = s; await finishGame(current, 'game over'); gamesFinished++; }
      if (OPT.games && gamesFinished >= OPT.games) { await shutdown(0, `${gamesFinished} game(s) finished`); break; }
      log('new-game');
      await waitVisible('start the next game');
      await clearConsent();
      if (stopping) break;
      if (!pageLive || cur.st !== 'gameOver' || cur.id !== s.id) { prev = null; continue; }   // changed while waiting: look again
      const n0 = navSeq;
      const over = c => c.st === 'gameOver' && c.id === s.id;
      const method = await tryControls(SITE.playAgain, c => !over(c), 3000, over);
      if (SITE.newGameReloads && (method || navSeq > n0)) {   // the site reloads the page after starting the new game: wait for it
        const t = now();
        while (now() - t < 15000 && !stopping && !(navSeq > n0 && pageLive)) await sleep(100);
        if (navSeq === n0) log('no-reload', { waitedMs: Math.round(now() - t) });
      }
      if (stopping) break;
      // No control confirmed it, but the game over screen is gone (the page reloaded or moved on): the loop looks again.
      if (!method && !(pageLive && navSeq === n0 && over(cur))) { log('play-again', { method: null, st: cur.st, pageLive }); prev = null; continue; }
      if (!method) throw new Error('could not start a new game');
      log('play-again', { method });
      prev = null; continue;
    }

    if (s.st === 'gameWon') {
      if (++winTries > 3) throw new Error('stuck on the "You Win" screen');
      if (current && current.id === s.id) { checkLastMove(s); current.last = s; }
      log('win', { mc: s.mc, sc: s.sc });
      if (winTries === 1) say(`2048 reached at move ${fmt(s.mc)}. Pressing Keep Going.`);
      const won = c => c.st === 'gameWon' && c.id === s.id;
      await clearConsent();
      const method = await tryControls(SITE.keepGoing, c => !won(c), 800, won);
      if (current && method) current.keepGoing = method;
      log('keep-going', { method, st: cur.st });
      continue;
    }
    winTries = 0;

    if (s.st !== 'playing' && s.st !== 'fresh') throw new Error(`unexpected game state "${s.st}"`);

    if (!current || current.id !== s.id) {
      if (current) await finishGame(current, 'replaced by another game');
      newGame(s, s.mc === 0 ? 'new' : 'resumed');
      await engine.reset();
      resync(s);
      if (s.mc > 0) say(`Resuming a game in progress at move ${fmt(s.mc)} (score ${fmt(s.sc)}).`);
    }
    checkLastMove(s);
    if (tileSum(s.b) - 4 * n4 !== s.sc) throw new Error(`score identity failed at move ${s.mc}`);
    const g = current;
    g.last = s;

    if (Math.max(...s.b) > MAX_ENGINE_RANK) { say('A 131072 tile! The engine cannot read boards past 65536, so the bot stops here.'); await shutdown(0, '131072 reached'); break; }
    for (const r of s.b) if (r >= 11 && !g.firstTile[r]) { g.firstTile[r] = s.mc; log('tile', { tile: 2 ** r, mc: s.mc, sc: s.sc }); say(`New tile ${fmt(2 ** r)} at move ${fmt(s.mc)}, score ${fmt(s.sc)}.`); }

    // Planned reload (asked for by the health check when the page's memory keeps growing). Only here: the last move
    // has just been checked, the game is in play, and no key is in flight. Both sites save the game after every
    // move, so the same game must come back, tile for tile; anything else stops the bot.
    if (reloadWanted && s.st === 'playing') {
      reloadWanted = false;
      if (await pageHidden()) { log('no-reload-hidden', { mc: s.mc }); continue; }   // the next health check asks again
      const pre = { id: s.id, mc: s.mc, sc: s.sc, b: boardString(s.b) };
      log('planned-reload', pre);
      const a0 = attachedSeq; pageLive = false;
      await P.send('Page.reload', {});
      for (let i = 0; i < 300 && attachedSeq === a0 && !attachFailed && !stopping; i++) await sleep(100);
      if (stopping) break;
      if (attachedSeq === a0) { pendingReload = pre; prev = null; continue; }   // not back yet: the loop recovers, then checks
      checkReloaded(pre); continue;
    }

    // Ask the engine.
    const t0 = now();
    const dir = await engine.move(boardString(s.b));
    const ms = now() - t0;
    g.engMs.push(ms); if (ms > 1000) g.slow++;
    if (stopping) break;
    if (dir === 'g') {
      if (legalMoves(s.b).length) throw new Error(`the engine says game over at move ${s.mc}, but moves are possible`);
      await waitState(c => c.st === 'gameOver', 3000); continue;
    }
    if (!afterstate(s.b, dir).moved) throw new Error(`the engine chose an illegal move (${dir}) at move ${s.mc}`);
    // A move in this game that the bot did not make (someone pressed a key in its window): the bot cannot vouch for
    // the game any more, so it stops, as the README says. Checked again after the pause before the key press, since
    // the pause is most of each cycle: the key must go to the board the engine was asked about.
    const changed = () => {
      if (pageLive && cur.id === s.id && cur.mc !== s.mc) throw new Error(notByBot(cur.mc));
      return !pageLive || cur.id !== s.id || cur.st !== s.st;          // the page changed meanwhile: look again
    };
    if (changed()) continue;

    // Press the key, at most --pace moves per second, and wait for the page to register it.
    const wait = MIN_KEY_MS - (now() - lastKeyT); if (wait > 0) await sleep(wait);
    if (stopping) break;
    if (changed()) continue;
    lastKeyT = now();
    if (!(await key(...ARROW[dir]))) continue;
    const ok = await waitState(c => c.mc !== s.mc || c.id !== s.id, 1000);
    if (!ok) {
      g.dropped++;
      const action = await recover('key not registered within 1 s');
      log('recovered', { action, st: cur.st, mc: cur.mc });
      if (g.dropped > 20 || g.recoveries > 20) throw new Error('too many keys were not registered; stopping');
      if (cur.id === g.id) resync(cur); else prev = null;
      continue;
    }
    prev = s; prevDir = dir; g.moves++;
    g.pendingMoves += dir;
    if (g.pendingMoves.length >= 500) flushMoves(g);

    // Health every minute, disk every 30 minutes, a progress line every 30 seconds.
    if (now() - lastHealth > 60000) {
      lastHealth = now();
      const m = Object.fromEntries((await P.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]));
      const rss = engine.rssMB(); if (rss) g.peakRssMB = Math.max(g.peakRssMB, rss);
      const info = await pageInfo();
      const h = { mc: cur.mc, heapMB: m.JSHeapUsedSize ? +(m.JSHeapUsedSize / 1048576).toFixed(1) : null, domNodes: m.Nodes ?? null, vis: info?.vis, modal: info?.modal?.length, engineRamMB: rss };
      log('health', h);
      if (h.heapMB === null || h.heapMB > 300 || h.domNodes > 30000) log('health-warning', h);
      if (info?.consent) await rejectConsent();
      // Some pages keep growing (2048game.com with its ads: ~40 MB a minute in testing). A reload clears that; it is
      // done at the top of the loop, after the next move is checked. A minimised window on a site that needs it shown
      // cannot reload, so the bot waits until the window is restored.
      if (h.heapMB > OPT.reloadMB && !reloadWanted) {
        if (SITE.needsVisible && !OPT.headless && info?.vis === 'hidden') {
          if (!hiddenReloadSaid) { hiddenReloadSaid = true; log('no-reload-hidden', h); say(`The ${SITE.name} page is using ${Math.round(h.heapMB)} MB; the bot refreshes it once the window is restored.`); }
        } else reloadWanted = true;
      }
    }
    if (now() - lastDiskCheck > 30 * 60000) {
      lastDiskCheck = now();
      const d = diskUse(); log('disk', d);
      if (d.totalMB > DISK_STOP_MB) { say(`Stopping: the bot's folder reached ${d.totalMB} MB (Chrome profile ${d.profileMB} MB, logs ${d.runsMB} MB).`); await shutdown(0, 'disk budget reached'); break; }
      if (d.totalMB > DISK_WARN_MB && !diskWarned) { diskWarned = true; log('disk-warning', d); }
      if (fs.existsSync(MODEL_STORE())) log('background-download', { folder: MODEL_STORE() });
    }
    if (now() - lastProgressT > 30000) {
      lastProgressT = now();
      const mins = (now() - g.startT) / 60000;
      say(`move ${fmt(cur.mc)} | score ${fmt(cur.sc)} | top tile ${fmt(topTile(cur.b))} | ${(g.moves / (mins * 60)).toFixed(1)} moves/s | engine ${pct(g.engMs.slice(-500), 0.5)} ms median | engine RAM ${g.peakRssMB ? (g.peakRssMB / 1024).toFixed(1) + ' GB' : '?'}`);
      log('progress', { mc: cur.mc, sc: cur.sc, top: topTile(cur.b), moves: g.moves, minutes: +mins.toFixed(2) });
    }
  }
}
