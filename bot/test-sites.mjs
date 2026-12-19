// Offline check of the 2048game.com adapter in sites.mjs against the site's own game code:
//   node bot/test-sites.mjs [games]        (or: npm run test:sites)
//
// Each run downloads the game's current scripts from https://2048game.com/ (seven of the /js/ scripts the page lists:
// keyboard_input_manager, html_actuator_local, grid, tile, local_storage_manager, game_manager, application; the
// others are polyfills) into a temporary folder under the system temp folder, and deletes that folder at the end.
// No copy of the site's code is kept in this repository. The scripts run in a stand-in page (Node's vm module with a small fake DOM: no browser, no
// ads, no network) after the adapter's INIT script, which runs first as it does in Chrome. Moves are keydown events
// with the arrow key codes bridge.mjs sends, read by the site's own KeyboardInputManager. "Keep playing" and
// "Try again" are pressed through the controls listed in sites.mjs: the button's own click handler (only while the
// site's message box shows the class the bot's selector needs) or the window.__bot fallback.
//
// It plays [games] random games (default 60) and checks:
//  - every reported state against the site's game: the board equals the one the game saved after the move
//    (cells[x][y], turned into the bot's row-major ranks), the score equals the previous score plus that move's merges,
//    the board is the previous board after that move plus one new 2 or 4 (rules.mjs), the derived move count goes up
//    by one, and a key that cannot move the board reports nothing
//  - the state: fresh at the start, gameOver exactly when no move is left (and the saved game is then cleared),
//    gameWon only with a 2048 tile, and the site's message box carries game-over / game-won when the bot looks for it
//  - the game id: kept across a reload mid-game, new after "Try again", and the same new game after the reload that
//    "Try again" triggers
//  - a saved game from before the bot (no id): a new id and the move count derived from board and score
//  - "Keep playing": the button, the window.__bot.keepPlaying() fallback, and the fallback's second call that clears a
//    "You win!" message drawn a frame after the state changed; a reload before the next move shows the win screen again
//  - "Try again": the button, and window.__bot.restart(), which refuses while the game is not over
//  - new tiles: the share of 4s is close to 10% (judged only when the games made 1,000 new tiles or more)
//  - the adapter refuses games the engine cannot play: a board that is not 4x4 (from altered copies of the site's
//    scripts, or from a saved 5x5 game), a game with three start tiles, and new tiles that do not follow the 90/10 rule
//    (both from altered scripts), and reports nothing after it refused; for the saved 5x5 game and the three start tiles
//    it reports one state before it refuses, which the test allows (the bot presses no key before "attached")
//  - the adapter reports a page that is not the game
//  - the adapter also attaches when the page's script load events fire first (Rocket Loader), not only through
//    requestAnimationFrame
// It does not check layout, visibility on screen, ads, or anything else that needs a real browser.
//
// Exit codes: 0 all checks passed; 1 a check failed (an error inside the site's scripts or the test counts as one);
// 2 the test could not run (bad argument, the download failed, the page no longer lists the scripts this test loads,
// or the temporary folder could not be made or written).
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { SITES } from './sites.mjs';
import { afterstate, spawnedRank, legalMoves, boardString } from './rules.mjs';

const S = SITES['2048game'];
// Says what it is: a test program, not a browser.
const UA = '2048-bot-site-test/1.0';
// The site's scripts this test runs, by file name in the page's <script src="/js/..."> tags. The page also loads three
// small polyfills (bind, classList, requestAnimationFrame) that Node does not need.
const NEEDED = ['keyboard_input_manager', 'html_actuator_local', 'grid', 'tile', 'local_storage_manager', 'game_manager', 'application'];
const KEY = { u: ['ArrowUp', 38], d: ['ArrowDown', 40], l: ['ArrowLeft', 37], r: ['ArrowRight', 39] };   // as bridge.mjs sends them

const arg = process.argv[2];
const GAMES = arg === undefined ? 60 : Number(arg);
if (!Number.isInteger(GAMES) || GAMES < 1) {
  console.error('Usage: node bot/test-sites.mjs [games]   (games: a whole number, 1 or more; default 60)');
  process.exit(2);
}

// ---------- download ----------
class CannotRun extends Error {}
async function get(url, accept) {
  let res, text;
  try {
    res = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en' }, signal: AbortSignal.timeout(30000) });
    text = await res.text();
  } catch (e) {
    throw new CannotRun(`network error on ${url}: ${e.cause?.code || e.cause?.message || e.message}`);
  }
  if (!res.ok) throw new CannotRun(`${url} answered HTTP ${res.status} ${res.statusText}`);
  return { text, type: res.headers.get('content-type') || '', url: res.url };
}

async function download(dir) {
  const page = await get(S.url, 'text/html,application/xhtml+xml');
  const html = page.text.replace(/<!--[\s\S]*?-->/g, '');   // the page keeps an old <script src="/js/all.js"> in a comment
  const listed = [];
  for (const m of html.matchAll(/<script\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\1/gi)) {
    let u;
    try { u = new URL(m[2].replace(/&amp;/g, '&'), page.url); } catch { continue; }
    if (S.hostRe.test(u.hostname) && u.pathname.startsWith('/js/')) listed.push({ name: path.posix.basename(u.pathname, '.js'), url: u.href });
  }
  const missing = NEEDED.filter(n => !listed.some(s => s.name === n));
  if (missing.length) {
    const title = (page.text.match(/<title[^>]*>([^<]*)/i)?.[1] || '').trim();
    throw new CannotRun(`the page ${page.url} no longer lists ${missing.map(n => n + '.js').join(', ')}, so the site has changed `
      + `(or served something other than the game). /js/ scripts it lists: ${listed.map(s => s.name + '.js').join(', ') || 'none'}. `
      + `Page title: "${title}", ${Buffer.byteLength(page.text)} bytes.`);
  }
  const scripts = [];
  for (const s of listed) {   // in page order
    if (!NEEDED.includes(s.name) || scripts.some(x => x.name === s.name)) continue;
    const r = await get(s.url, '*/*');
    if (!/javascript|ecmascript/i.test(r.type) || !r.text.trim()) throw new CannotRun(`${s.url} did not return a script (content-type "${r.type}", ${r.text.length} bytes)`);
    const file = path.join(dir, s.name + '.js');
    fs.writeFileSync(file, r.text);
    scripts.push({ name: s.name, url: s.url, file, bytes: Buffer.byteLength(r.text), sha: createHash('sha256').update(r.text).digest('hex').slice(0, 12) });
  }
  return { listed, scripts };
}

// ---------- the stand-in page ----------
// Just enough DOM for the site's KeyboardInputManager and HTMLActuator: elements that keep their classes, children
// and listeners. querySelector answers any selector; the ones the site is known to use are listed so that a new one
// is reported at the end (a hint that the site changed), not treated as a failure.
class El {
  constructor(name) {
    this.name = name; this.children = []; this.classes = new Set(); this.attrs = {}; this.on = {}; this.textContent = ''; this.p = null;
    this.classList = { add: c => { this.classes.add(c); }, remove: c => { this.classes.delete(c); }, contains: c => this.classes.has(c) };
  }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getElementsByTagName(tag) { return tag === 'p' ? [this.p ||= new El('p')] : []; }
  addEventListener(type, f) { (this.on[type] ||= []).push(f); }
}
const KNOWN_SELECTORS = ['.tile-container', '.score-container .value', '.best-container .value', '.game-message', '.score-sharing',
  '.retry-button', '.restart-button', '.keep-playing-button'];
const unknownSelectors = new Set();

let SRC = null, ORDER = null, URLS = null;   // filled after the download: source by script name, page order, URLs

function page(store, seed, { src = SRC, scriptEvents = false } = {}) {
  const states = [], events = [], els = new Map();
  let rafQ = [], reloads = 0;
  const el = sel => { if (!els.has(sel)) els.set(sel, new El(sel)); return els.get(sel); };
  const doc = new El('document');
  Object.assign(doc, {
    readyState: 'loading',
    querySelector: sel => { if (!KNOWN_SELECTORS.includes(sel)) unknownSelectors.add(sel); return el(sel); },
    getElementsByClassName: cls => [el('.' + cls)],
    createElement: tag => new El(tag),
  });
  const loc = { hostname: '2048game.com', pathname: '/', protocol: 'https:' };
  Object.defineProperty(loc, 'href', { get: () => S.url, set: () => { reloads++; }, enumerable: true });
  const ctx = {
    document: doc, location: loc, navigator: {},
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: k => { store.delete(k); } },
    requestAnimationFrame: cb => { rafQ.push(cb); return rafQ.length; },
    __botState: j => { states.push(JSON.parse(j)); },
    __botEvent: j => { events.push(JSON.parse(j)); },
    console, crypto: globalThis.crypto,
  };
  ctx.window = ctx; ctx.top = ctx;
  vm.createContext(ctx);
  // The game's random numbers come from a seeded generator here, so runs repeat. This is the test page only: the bot
  // itself never touches the game's Math.random.
  vm.runInContext(`(() => { let s = ${seed} >>> 0; Math.random = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; })()`, ctx);
  vm.runInContext(S.init, ctx, { filename: 'sites.mjs (2048game INIT)' });
  for (const name of ORDER) {
    try { vm.runInContext(src[name], ctx, { filename: URLS[name] }); }
    catch (e) { throw new Error(`the site's ${name}.js threw in the test page: ${e.message}`); }
    if (scriptEvents) for (const f of doc.on.load || []) f({ type: 'load', target: { tagName: 'SCRIPT' } });
  }
  if (scriptEvents) { doc.readyState = 'interactive'; for (const f of doc.on.DOMContentLoaded || []) f({ type: 'DOMContentLoaded' }); }
  const frames = () => {
    for (let i = 0; rafQ.length; i++) {
      if (i > 50) throw new Error('requestAnimationFrame callbacks keep queueing more');
      const q = rafQ; rafQ = []; q.forEach(cb => cb(0));
    }
  };
  frames();   // the site builds its game in a requestAnimationFrame callback
  // A real key press: keydown with the key code the bot sends; the site's KeyboardInputManager maps it to a move.
  const press = (d, { frame = true } = {}) => {
    const [key, vk] = KEY[d], n = states.length;
    const e = { type: 'keydown', key, code: key, keyCode: vk, which: vk, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: doc, preventDefault() {} };
    for (const f of doc.on.keydown || []) f(e);
    if (frame) frames();
    return states.length > n;
  };
  // A control from sites.mjs. 'click': the bot looks for "<message box classes> <button>" among shown elements and
  // calls its click(); here, the button's own click listeners run only while the site's message box has those classes.
  // Returns whether a new state was reported. 'js': the fallback expression's own return value.
  const control = (c, { frame = true } = {}) => {
    const n = states.length;
    if (c.how === 'js') { const v = vm.runInContext(c.js, ctx); if (frame) frames(); return v; }
    const m = /^((?:\.[\w-]+)+) (\.[\w-]+)$/.exec(c.sel || '');
    if (c.how !== 'click' || !m) throw new Error(`the test does not know how to press control ${JSON.stringify(c)}`);
    const box = el('.game-message');
    if (!m[1].split('.').filter(Boolean).every(cls => cls === 'game-message' || box.classes.has(cls))) return false;
    for (const f of el(m[2]).on.click || []) f({ type: 'click', preventDefault() {} });
    frames();
    return states.length > n;
  };
  const last = () => states[states.length - 1];
  const message = () => [...el('.game-message').classes];
  return { ctx, states, events, last, press, control, frames, message, reloads: () => reloads };
}

const KEEP_CLICK = S.keepGoing.find(c => c.how === 'click'), KEEP_JS = S.keepGoing.find(c => c.how === 'js');
const AGAIN_CLICK = S.playAgain.find(c => c.how === 'click'), AGAIN_JS = S.playAgain.find(c => c.how === 'js');

// The game the site saved (column-major cells[x][y]) in the bot's row-major ranks.
const saved = store => JSON.parse(store.get('gameState'));
const savedRanks = store => {
  const b = new Array(16).fill(0), cells = saved(store).grid.cells;
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) { const c = cells[x][y]; if (c) b[y * 4 + x] = Math.log2(c.value); }
  return b;
};
const savedGame = (size, tiles, score) => {
  const cells = Array.from({ length: size }, () => new Array(size).fill(null));
  for (const [x, y, value] of tiles) cells[x][y] = { position: { x, y }, value };
  return JSON.stringify({ grid: { size, cells }, score, over: false, won: false, keepPlaying: false });
};

// ---------- the checks ----------
let fails = 0;
const ok = (cond, msg) => { if (!cond) { fails++; if (fails <= 40) console.log('FAIL', msg); } };
const J = x => JSON.stringify(x);

async function checks() {
  const DIR4 = ['u', 'r', 'd', 'l'];
  let moves = 0, maxTile = 0, spawns = 0, fours = 0, reloadChecks = 0;
  for (let g = 0; g < GAMES; g++) {
    const store = new Map();
    let p = page(store, 1000 + g);
    ok(p.events.length === 1 && p.events[0].type === 'attached', `game ${g}: attached once, got ${J(p.events)}`);
    const s0 = p.last();
    if (!s0) { ok(false, `game ${g}: no state reported`); continue; }
    ok(s0.st === 'fresh' && s0.mc === 0 && s0.sc === 0 && s0.b.filter(Boolean).length === 2 && s0.p === '/', `game ${g}: fresh start ${J(s0)}`);
    ok(boardString(savedRanks(store)) === boardString(s0.b), `game ${g}: start board = saved board`);
    const id = s0.id;
    let rnd = 7 + g;
    for (let step = 0; step < 5000; step++) {
      const s = p.last();
      if (s.st === 'gameOver') break;
      if (s.st === 'gameWon') {   // rare in random play; the win screen has its own test below
        ok(p.control(KEEP_CLICK), `game ${g}: Keep playing reported`);
        ok(p.last().st === 'playing', `game ${g}: state after Keep playing: ${p.last().st}`);
        continue;
      }
      rnd = (Math.imul(rnd, 1103515245) + 12345) & 0x7fffffff;
      const d = DIR4[(rnd >>> 16) % 4];
      const legal = legalMoves(s.b).includes(d);
      const moved = p.press(d);
      ok(moved === legal, `game ${g} move ${s.mc}: page moved=${moved} but the rules say legal=${legal} (${boardString(s.b)} ${d})`);
      if (!moved) continue;
      moves++;
      const t = p.last();
      ok(t.id === id, `game ${g}: same id during a game`);
      ok(t.mc === s.mc + 1, `game ${g}: move count ${s.mc} -> ${t.mc}`);
      const r = spawnedRank(s.b, d, t.b);
      ok(r > 0, `game ${g}: board ${boardString(s.b)} ${d} -> ${boardString(t.b)} is not that move plus one new 2 or 4`);
      if (r) { spawns++; if (r === 2) fours++; }
      const gained = afterstate(s.b, d).gained;
      ok(t.sc === s.sc + gained, `game ${g}: score ${s.sc} -> ${t.sc}, the move's merges give ${gained}`);
      const stuck = legalMoves(t.b).length === 0;
      ok((t.st === 'gameOver') === stuck, `game ${g}: state ${t.st} with ${stuck ? 'no' : 'some'} moves left (${boardString(t.b)})`);
      ok(t.st !== 'gameWon' || Math.max(...t.b) >= 11, `game ${g}: gameWon without a 2048 tile`);
      if (t.st !== 'gameOver') {
        ok(boardString(savedRanks(store)) === boardString(t.b), `game ${g}: reported board = saved board (orientation)`);
        ok(saved(store).score === t.sc, `game ${g}: reported score ${t.sc} = saved score ${saved(store).score}`);
      }
      maxTile = Math.max(maxTile, ...t.b);
      if (step === 40 && t.st === 'playing') {   // reload mid-game: same game, same id and move count
        ok(p.control(AGAIN_CLICK) === false && p.reloads() === 0, `game ${g}: Try again is not shown mid-game`);
        const before = t;
        p = page(store, 99);
        const a = p.last();
        ok(a && a.id === id && a.mc === before.mc && a.sc === before.sc && boardString(a.b) === boardString(before.b) && a.st === before.st, `game ${g}: reload keeps the game ${J([before, a])}`);
        reloadChecks++;
      }
    }
    const end = p.last();
    ok(end.st === 'gameOver', `game ${g}: ended in gameOver, got ${end.st}`);
    ok(legalMoves(end.b).length === 0, `game ${g}: final board has no moves`);
    ok(!store.has('gameState'), `game ${g}: saved game cleared at game over`);
    ok(p.message().includes('game-over'), `game ${g}: the message box shows game-over (classes: ${p.message().join(' ')})`);
    // Try again, the way the bot presses it: a new game with a new id, then the page reloads.
    ok(p.control(AGAIN_CLICK), `game ${g}: Try again reported`);
    const n = p.last();
    ok(n.st === 'fresh' && n.id !== id && n.mc === 0 && n.sc === 0, `game ${g}: Try again gives a fresh new game ${J(n)}`);
    ok(p.reloads() === 1, `game ${g}: Try again reloads the page once (${p.reloads()})`);
    ok(!p.message().includes('game-over'), `game ${g}: Try again clears the game-over message`);
    p = page(store, 5);
    ok(p.last()?.id === n.id && boardString(p.last().b) === boardString(n.b) && p.last().st === 'fresh', `game ${g}: after the reload, the same new game`);
    await new Promise(r => setImmediate(r));   // lets Ctrl+C through between games
  }
  const share = spawns ? fours / spawns : 0;
  if (spawns >= 1000) ok(Math.abs(share - 0.1) < 5 * Math.sqrt(0.09 / spawns), `new tiles: ${(100 * share).toFixed(1)}% 4s in ${spawns}, want about 10%`);
  console.log(`${GAMES} random games: ${moves.toLocaleString('en')} moves, top tile ${2 ** maxTile}, ${reloadChecks} mid-game reloads, `
    + `new tiles ${(100 * share).toFixed(1)}% 4s of ${spawns.toLocaleString('en')}${spawns >= 1000 ? '' : ' (too few to judge the 10% rule)'}`);

  // Win screen: a saved game from before the bot (no id), one merge from 2048. Two 1024s built from 2s and one 2:
  // score 2 * 1024 * 9 = 18432; the derived move count is 1025 tiles - 2 start tiles = 1023.
  {
    const store = new Map();
    store.set('gameState', savedGame(4, [[0, 0, 1024], [1, 0, 1024], [3, 3, 2]], 18432));
    const preWin = new Map(store);
    let p = page(store, 3);
    const s0 = p.last();
    ok(s0 && s0.st === 'playing' && s0.mc === 1023 && s0.sc === 18432 && typeof s0.id === 'string' && s0.id, `saved game without an id: ${J(s0)} (want playing, move count 1023, a new id)`);
    ok(p.press('l'), 'the merge move');
    ok(p.last().st === 'gameWon' && p.last().mc === 1024, `won state, got ${J(p.last())}`);
    ok(p.message().includes('game-won'), `the message box shows game-won (classes: ${p.message().join(' ')})`);
    p = page(store, 4);
    ok(p.last().st === 'gameWon' && p.message().includes('game-won'), `reload on the win screen keeps the win screen, got ${p.last().st}`);
    ok(!p.press('r'), 'no move while the win screen shows');
    ok(p.control(KEEP_CLICK), 'Keep playing (button) reported');
    ok(p.last().st === 'playing' && !p.message().includes('game-won'), `after Keep playing: ${p.last().st}, message ${p.message().join(' ')}`);
    const id = p.last().id;
    // The site saves keepPlaying only with the next move, so a reload before it shows the win screen again.
    {
      const q = page(new Map(store), 12);
      ok(q.last().st === 'gameWon' && q.last().id === id, `reload before the next move shows the win screen again, same id: ${J(q.last())}`);
      ok(q.control(KEEP_JS) === true && q.last().st === 'playing' && !q.message().includes('game-won'), `keepPlaying fallback: ${q.last().st}, message ${q.message().join(' ')}`);
    }
    ok(p.press('r') || p.press('d'), 'a move after Keep playing');
    p = page(store, 6);
    ok(p.last().st === 'playing' && p.last().id === id, `reload after Keep playing and a move stays playing, same id: ${J(p.last())}`);
    // The fallback called before the "You win!" message is drawn (the site draws it on the next frame): its second
    // call on the frame after must clear the message, without a second report.
    {
      const q = page(preWin, 13);
      ok(q.press('l', { frame: false }) && q.last().st === 'gameWon', 'won, message not drawn yet');
      ok(q.control(KEEP_JS, { frame: false }) === true && q.last().st === 'playing', 'keepPlaying fallback before the message is drawn');
      const n = q.states.length;
      q.frames();
      ok(!q.message().includes('game-won') && q.states.length === n, `late "You win!" message cleared (message ${q.message().join(' ')}, ${q.states.length - n} extra reports)`);
    }
  }
  console.log('win screen: Keep playing (button and fallback), a reload on it, the late "You win!" message: checked');

  // Try again fallback
  {
    const store = new Map(), p = page(store, 11);
    ok(typeof p.ctx.__bot?.keepPlaying === 'function' && typeof p.ctx.__bot?.restart === 'function', 'window.__bot handlers exist');
    const id = p.last().id;
    ok(p.control(AGAIN_JS) === false && p.last().id === id && p.reloads() === 0, 'window.__bot.restart() refuses mid-game');
    for (let i = 0, r = 5; i < 20000 && p.last().st !== 'gameOver'; i++) { r = (Math.imul(r, 1103515245) + 12345) & 0x7fffffff; p.press('urdl'[(r >>> 16) % 4]); }
    ok(p.last().st === 'gameOver', 'reached game over for the fallback test');
    ok(p.control(AGAIN_JS) === true && p.last().id !== id && p.last().st === 'fresh' && p.reloads() === 1, `window.__bot.restart() after game over starts a new game and reloads: ${J(p.last())}`);
  }
  console.log('Try again fallback (refuses mid-game, works after game over): checked');

  // The adapter must refuse games the engine cannot play. Each case but the saved 5x5 game runs altered copies of the
  // site's scripts.
  {
    const altered = (name, re, to, what) => {
      if (!re.test(SRC[name])) { ok(false, `cannot build the "${what}" case: ${name}.js has nothing matching ${re}`); return null; }
      return { ...SRC, [name]: SRC[name].replace(re, to) };
    };
    const refuses = (what, src, want, store = new Map()) => {
      if (!src) return;
      const p = page(store, 21, { src });
      ok(!p.events.some(e => e.type === 'attached') && p.events.some(e => e.type === 'attach-failed' && e.data === want), `${what}: want attach-failed "${want}", got ${J(p.events)}`);
      const n = p.states.length;
      for (const d of 'urdl') p.press(d);
      ok(p.states.length === n, `${what}: ${p.states.length - n} states reported after it refused`);
    };
    const NOT4 = 'the board is not 4x4', NOTSTD = 'not a standard game (4x4 board, two start tiles)', SPAWN = 'new tiles no longer follow the standard 90/10 rule';
    refuses('5x5 board', altered('application', /new GameManager\(\s*4\s*,/, 'new GameManager(5, ', '5x5 board'), NOT4);
    refuses('saved 5x5 game', SRC, NOTSTD, new Map([['gameState', savedGame(5, [[0, 0, 2], [4, 4, 4]], 0)]]));
    refuses('three start tiles', altered('game_manager', /this\.startTiles\s*=\s*2\s*;/, 'this.startTiles = 3;', 'three start tiles'), NOTSTD);
    refuses('new tiles 80/20', altered('game_manager', /Math\.random\(\)\s*<\s*0?\.9(\s*\?\s*2\s*:\s*4)/, 'Math.random() < 0.8$1', 'new tiles 80/20'), SPAWN);
    refuses('new tiles 10/90', altered('game_manager', /(Math\.random\(\)\s*<\s*0?\.9\s*\?\s*)2(\s*:\s*)4/, '$14$22', 'new tiles 10/90'), SPAWN);
  }
  console.log('refuses: 5x5 board, saved 5x5 game, three start tiles, new tiles 80/20 and 10/90: checked');

  // Script load events first (Rocket Loader inserts the scripts as elements): the adapter attaches all the same.
  {
    const p = page(new Map(), 31, { scriptEvents: true });
    ok(p.events.length === 1 && p.events[0].type === 'attached' && p.last()?.st === 'fresh', `attach through script load events: ${J(p.events)}`);
    ok(p.press('l') || p.press('r') || p.press('u'), 'a move after attaching through script load events');
  }
  // A page that is not the game.
  {
    const events = [];
    const ctx = { location: { hostname: '2048game.com', pathname: '/about', protocol: 'https:', href: 'https://2048game.com/about' }, __botEvent: j => events.push(JSON.parse(j)), __botState() {}, document: {}, requestAnimationFrame() {} };
    ctx.window = ctx; ctx.top = ctx; vm.createContext(ctx); vm.runInContext(S.init, ctx);
    ok(events.length === 1 && events[0].type === 'wrong-page', `wrong page reported: ${J(events)}`);
  }
  console.log('attach through script load events, wrong page reported: checked');
}

// ---------- run ----------
let TMP = null;
process.on('exit', () => { if (TMP) try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });
process.on('SIGINT', () => { console.log('\nStopped.'); process.exit(130); });
process.on('SIGHUP', () => process.exit(129));   // console window closed: the exit handler still deletes the folder

console.log(`2048game.com adapter test: downloading the game's scripts from ${S.url} into a temporary folder (deleted at the end)`);
let dl;
try {
  TMP = fs.mkdtempSync(path.join(os.tmpdir(), '2048-bot-test-sites-'));
  dl = await download(TMP);
} catch (e) {
  // A download problem, or any other error before the checks start (such as the temporary folder): code 2.
  console.log(`Cannot run the test: ${e instanceof CannotRun ? e.message : `unexpected error while making the temporary folder or saving the scripts: ${e?.stack || e}`}`);
  process.exit(2);
}
const notRun = [...new Set(dl.listed.map(s => s.name).filter(n => !NEEDED.includes(n)))];
console.log(`  the page lists ${dl.listed.length} scripts under /js/; running ${dl.scripts.length} of them`
  + `${notRun.length ? ` (not run: ${notRun.map(n => n + '.js').join(', ')})` : ''}:`);
for (const s of dl.scripts) console.log(`  ${(s.name + '.js').padEnd(28)} ${String(s.bytes).padStart(6)} bytes  sha256 ${s.sha}`);
SRC = Object.fromEntries(dl.scripts.map(s => [s.name, fs.readFileSync(s.file, 'utf8')]));
ORDER = dl.scripts.map(s => s.name);
URLS = Object.fromEntries(dl.scripts.map(s => [s.name, s.url]));

try {
  await checks();
} catch (e) {
  fails++;
  console.log('FAIL the test stopped on an error:', e?.stack || e);
}
if (unknownSelectors.size) console.log(`note: the site's scripts also looked up ${[...unknownSelectors].join(', ')} (not in this test's list; the site may have changed)`);
if (fails > 40) console.log(`(${fails - 40} more failures not shown)`);
console.log(fails ? `${fails} FAILURE(S)` : 'all checks passed');
process.exit(fails ? 1 : 0);
