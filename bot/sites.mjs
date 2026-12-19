// Site adapters: everything the bridge needs to know about one 2048 website.
//
// Each adapter's INIT script runs at the start of every page load (before the site's own scripts) and reports the
// game through two bindings: __botState({st, sc, mc, id, b, p}) on every change and __botEvent({type, data}) for
// attached / attach-failed / wrong-page. It only reads the game: 16 tiles (row-major ranks, row 0 at the top),
// score, move count, state (fresh | playing | gameWon | gameOver), a game id and the page path.
//
// Controls (keep going after 2048, new game after game over) are tried in order until the game's state changes:
//   focus-enter  focus a visible element matching sel (and text), then a real Enter key press
//   click        the element's own click() on a visible element matching sel (and text); no screen coordinates
//   js           an expression calling the game's own handler for that button (a logged fallback)

const prelude = (hostRe, paths) => `
  if (window.top !== window) return;
  const ev = (type, data) => { try { __botEvent(JSON.stringify({ type, data })); } catch (e) {} };
  if (!${hostRe}.test(location.hostname) || !${JSON.stringify(paths)}.includes(location.pathname)) {
    if (location.protocol.startsWith('http')) ev('wrong-page', location.href);
    return;
  }`;

// ---------- play2048.co: Svelte store, found by its methods ----------
// The main page (/) and /classic run the same game code. The main page adds power-ups (undo, swap two tiles, remove
// tiles by value) that players earn as they go; the bot never uses them, so a game there is a plain 2048 game.
const svelteInit = paths => `(() => {${prelude('/^play2048\\.co$/', paths)}
  const attach = async () => {
    const s = document.querySelector('script[type=module][src*="/assets/index-"]') || document.querySelector('script[type=module]');
    if (!s) throw new Error('no module script');
    const mod = await import(s.src);
    const store = Object.values(mod).find(v => v && v.subscribe && v.move && v.sanitize && v.continueAfterWin);
    if (!store) throw new Error('game store not found (the site may have changed)');
    // reset() is only allowed after a game is over; it refuses (returns false) otherwise.
    let last = null;
    window.__bot = {
      continueAfterWin: () => store.continueAfterWin(),
      reset: () => { if (!last || last.state !== 'gameOver') return false; store.reset(); return true; },
    };
    store.subscribe(g => {
      last = g;
      const b = new Array(16).fill(0);
      for (const row of g.board) for (const c of row) if (c) b[c.position.y * 4 + c.position.x] = Math.round(Math.log2(c.value));
      __botState(JSON.stringify({ st: g.state, sc: g.score, mc: g.moveCount, id: g.id, b, p: location.pathname }));
    });
    ev('attached', s.src.split('/').pop());
  };
  const go = () => attach().catch(e => ev('attach-failed', String(e)));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();`;
const CLASSIC = {
  key: 'classic',
  name: 'play2048.co/classic',
  url: 'https://play2048.co/classic',
  hostRe: /^play2048\.co$/,
  paths: ['/classic'],
  init: svelteInit(['/classic']),
  keepGoing: [
    { how: 'focus-enter', sel: 'button', text: '/Keep Going/i' },
    { how: 'js', js: 'window.__bot.continueAfterWin()', label: 'store continueAfterWin()' },
  ],
  playAgain: [
    { how: 'focus-enter', sel: 'button', text: '/Play Again/i' },
    { how: 'js', js: 'window.__bot.reset()', label: 'store reset()' },
  ],
  newGameReloads: false,
  // Dialogs that block every move; Escape does not close them.
  modalSel: '[aria-modal="true"]',
  closeModal: [
    { how: 'focus-enter', sel: 'button', text: '/^\\s*Cancel\\s*$/i' },
    { how: 'focus-enter', sel: 'button', text: '/^\\s*(Close|No|Continue)\\s*$/i' },
  ],
  consentPresent: `!!document.querySelector('#cmpwrapper')?.shadowRoot?.querySelector('.cmpboxbtnno')`,
  consentReject: `(() => { const b = document.querySelector('#cmpwrapper')?.shadowRoot?.querySelector('.cmpboxbtnno'); if (!b) return false; b.click(); return true; })()`,
};
// The main page. Its game-over screen also offers "Undo"; the bot only ever presses "Play Again" there.
const PLAY2048 = { ...CLASSIC, key: 'play2048', name: 'play2048.co', url: 'https://play2048.co/', paths: ['/'], init: svelteInit(['/']) };

// ---------- 2048game.com: the original open-source 2048 (GameManager) ----------
// The page builds its game inside a requestAnimationFrame callback and keeps no global reference to it, so the
// INIT script wraps requestAnimationFrame until GameManager exists, then wraps three of its methods to report
// after they run: setup (new or restored game), actuate (after every move), keepPlaying (which does not actuate).
// The site has no move counter or game id. The move count follows from the board and score: every move adds one
// tile, a fresh game has two, and the score shows how many tiles were 4s. The game id is kept in localStorage
// under 'bot2048:game' next to a signature of the board, so it survives reloads and changes on a new game.
const GAME2048 = {
  key: '2048game',
  name: '2048game.com',
  url: 'https://2048game.com/',
  hostRe: /^(www\.)?2048game\.com$/,
  paths: ['/'],
  init: `(() => {${prelude('/^(www\\.)?2048game\\.com$/', ['/'])}
  const KEY = 'bot2048:game';
  let gm = null, id = null, patched = false;
  const ranks = grid => {
    const b = new Array(16).fill(0);
    for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) { const c = grid.cells[x] && grid.cells[x][y]; if (c) b[y * 4 + x] = Math.round(Math.log2(c.value)); }
    return b;
  };
  const movesOf = (b, score) => {
    let S = 0, T = 0;
    for (const r of b) if (r) { S += 2 ** r; T += 2 ** r * (r - 1); }
    return S / 2 - (T - score) / 4 - 2;
  };
  const sig = (b, score) => b.join(',') + ':' + score;
  const report = () => {
    if (!gm || !gm.grid) return;
    const b = ranks(gm.grid), sc = gm.score, mc = movesOf(b, sc);
    const st = gm.over ? 'gameOver' : (gm.won && gm.keepPlaying !== true) ? 'gameWon' : mc === 0 ? 'fresh' : 'playing';
    try { localStorage.setItem(KEY, JSON.stringify({ id, sig: sig(b, sc) })); } catch (e) {}
    __botState(JSON.stringify({ st, sc, mc, id, b, p: location.pathname }));
  };
  const patch = () => {
    const GM = window.GameManager;
    if (patched || typeof GM !== 'function') return;
    patched = true;
    window.requestAnimationFrame = raf;
    const P = GM.prototype, setup = P.setup, actuate = P.actuate, keepPlaying = P.keepPlaying, restart = P.restart;
    if ([setup, actuate, keepPlaying, restart, P.addRandomTile].some(f => typeof f !== 'function')) { ev('attach-failed', 'GameManager is not the expected one (the site may have changed)'); return; }
    // The engine assumes new tiles are a 2 (90%) or a 4 (10%) in a random empty cell.
    const spawnRule = /Math\\.random\\(\\)\\s*<\\s*0?\\.9\\s*\\?\\s*2\\s*:\\s*4|0?\\.9\\s*>\\s*Math\\.random\\(\\)\\s*\\?\\s*2\\s*:\\s*4/;
    if (!spawnRule.test(String(P.addRandomTile)) || !/randomAvailableCell/.test(String(P.addRandomTile))) { ev('attach-failed', 'new tiles no longer follow the standard 90/10 rule'); return; }
    P.setup = function () {
      gm = this;
      if (this.size !== 4) { ev('attach-failed', 'the board is not 4x4'); gm = null; return setup.apply(this, arguments); }
      let saved = null, meta = null;
      try { saved = this.storageManager.getGameState(); } catch (e) {}
      try { meta = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
      // The id's random part comes from the browser's own generator, never the game's Math.random (the bot must
      // not touch the game's random numbers).
      id = saved && saved.grid && meta && meta.sig === sig(ranks(saved.grid), saved.score) ? meta.id
        : Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(1))[0].toString(36).slice(0, 4);
      const r = setup.apply(this, arguments);
      // A restored game could be another size; only a standard 4x4 game with two start tiles is playable.
      if (!this.grid || this.grid.size !== 4 || this.startTiles !== 2) { ev('attach-failed', 'not a standard game (4x4 board, two start tiles)'); gm = null; return r; }
      ev('attached', 'GameManager');
      return r;
    };
    P.actuate = function () { const r = actuate.apply(this, arguments); if (this === gm) report(); return r; };
    P.keepPlaying = function () { const r = keepPlaying.apply(this, arguments); if (this === gm) report(); return r; };
    // Fallbacks: the handlers the "Keep playing" and "Try again" buttons run. keepPlaying runs once more (unwrapped,
    // no second report) on the next frame, because the "You win!" message is drawn a frame after the state changes
    // and would otherwise stay on screen. restart refuses unless the game is over.
    window.__bot = {
      keepPlaying: () => { if (!gm) return false; const g = gm; P.keepPlaying.call(g); raf.call(window, () => keepPlaying.call(g)); return true; },
      restart: () => { if (!gm || !gm.over) return false; restart.call(gm); return true; },
    };
  };
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = function (cb) {
    patch();
    return raf.call(window, typeof cb === 'function' ? function (t) { patch(); return cb(t); } : cb);
  };
  // Backups in case the game is ever built outside a requestAnimationFrame callback: patch as soon as each script
  // has run (Rocket Loader inserts them as real script elements) and at DOMContentLoaded.
  const onScript = e => { if (e.target && e.target.tagName === 'SCRIPT') patch(); };
  document.addEventListener('load', onScript, true);
  document.addEventListener('DOMContentLoaded', patch);
})();`,
  keepGoing: [
    { how: 'click', sel: '.game-message.game-won .keep-playing-button' },
    { how: 'js', js: 'window.__bot.keepPlaying()', label: 'game keepPlaying()' },
  ],
  playAgain: [
    { how: 'click', sel: '.game-message.game-over .retry-button' },
    { how: 'js', js: 'window.__bot.restart()', label: 'game restart()' },
  ],
  newGameReloads: true,     // restart() ends with location.href = location.href
  // The adapter attaches through requestAnimationFrame, which a minimised window never runs: reloads and new games
  // wait until the window is shown (moves, and Keep playing through its fallback, work while minimised).
  needsVisible: true,
  modalSel: null,
  closeModal: [],
  // The consent dialog (InMobi, "We value your privacy"). While it is open, the site's own buttons ignore clicks
  // (keys still work), so the bot declines it as a visitor would: MORE OPTIONS, then REJECT ALL. The choice is
  // saved in the bot's Chrome profile, so it appears only once.
  consentPresent: `!![...document.querySelectorAll('#qc-cmp2-container button')].find(b => b.getClientRects().length > 0)`,
  consentReject: `(async () => {
    const c = document.querySelector('#qc-cmp2-container');
    if (!c) return false;
    const find = re => [...c.querySelectorAll('button')].find(b => b.getClientRects().length > 0 && re.test((b.textContent || '').trim()));
    const reject = /^(reject all|disagree|i do not accept)$/i;
    let r = find(reject);
    if (!r) {
      const more = find(/^more options$/i);
      if (!more) return false;
      more.click();
      for (let i = 0; i < 30 && !(r = find(reject)); i++) await new Promise(f => setTimeout(f, 100));
      if (!r) return 'opened more options, but found no reject button';
    }
    r.click();
    return 'clicked ' + r.textContent.trim();
  })()`,
};

export const SITES = { play2048: PLAY2048, classic: CLASSIC, '2048game': GAME2048 };

export const onSite = (site, url) => {
  try { const u = new URL(url); return site.hostRe.test(u.hostname) && site.paths.includes(u.pathname); } catch { return false; }
};
