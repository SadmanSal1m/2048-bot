// Starts, talks to and stops the patched macroxue engine. Two backends:
//   native (default)  2048-engine.exe (2048-engine on Linux), built from engine/ and run directly
//   wsl               the Linux build inside WSL2 Ubuntu (~/bot2048/2048-ai/2048b), as before
// One persistent raw TCP socket to 127.0.0.1 and one request in flight at a time.
// (Node's http and fetch reject the engine's bare-LF reply headers, so this parses them by hand.)
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

export const ENGINE_DIR = '~/bot2048/2048-ai';
// engine/upstream is macroxue/2048-ai at this commit; the native engine is built from it plus the bot's patches.
export const UPSTREAM_COMMIT = 'fee3359';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const WIN = process.platform === 'win32';

// --exec skips WSL's extra shell layer, which would re-split the script. Keep double quotes out of scripts.
const wslArgs = script => ['-d', 'Ubuntu', '--exec', 'bash', '-c', script];
export function wslSh(script, timeout = 20000) {
  return execFileSync('wsl', wslArgs(script), { encoding: 'utf8', timeout, windowsHide: true }).trim();
}
const shQuote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

function canConnect(port) {
  return new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

// Windows process lookups. tasklist and netstat ship with every Windows; both print CSV or columns that do not
// depend on the display language for the fields read here.
function tasklistRows(filter) {
  const out = execFileSync('tasklist', ['/FI', filter, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  return out.split(/\r?\n/).filter(l => l.startsWith('"')).map(l => [...l.matchAll(/"([^"]*)"/g)].map(m => m[1]));
}
// The process listening on 127.0.0.1:port (an engine started by another bot), or null.
function listeningPid(port) {
  const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  for (const line of out.split(/\r?\n/)) {
    const [proto, local, remote, , pid] = line.trim().split(/\s+/);
    // A listening socket is the only kind whose remote address is 0.0.0.0:0 (the state word is translated).
    if (proto === 'TCP' && remote === '0.0.0.0:0' && (local === `127.0.0.1:${port}` || local === `0.0.0.0:${port}`)) return +pid || null;
  }
  return null;
}

// Engine messages that are expected and not worth a log line.
function cleanStderr(text) {
  return text.replace(/^No such file or directory\s*$/gm, '')          // expected: no saved tables, by design
             .replace(/^.*Terminated\s+nice -n 10 \.\/2048b.*$/gm, '')  // bash's note when stop() ends the WSL engine
             .trim();
}

export class Engine {
  // backend: 'native' or 'wsl'. exe: the native engine program. extraArgs: more engine flags (tests, e.g. ['-T']).
  constructor({ port = 20480, depth = 8, log = () => {}, backend = 'native', exe = null, extraArgs = [] } = {}) {
    Object.assign(this, { port, depth, log, backend, exe, extraArgs });
    this.child = null; this.sock = null; this.buf = Buffer.alloc(0); this.waiter = null; this.closed = false;
    this.spawned = false;   // true only for an engine this object started; only those are ever killed
    // Anchored, so pgrep/pkill match only the WSL engine itself, not the bash wrapper or their own command line.
    this.pattern = `^[.]/2048b -S ${port} `;
    this.rssCache = null;
  }

  describe() { return this.backend === 'wsl' ? 'WSL Ubuntu' : path.basename(this.exe || 'engine'); }

  // The engine source's commit, for the games table.
  commit() { return this.backend === 'wsl' ? wslSh(`cd ${ENGINE_DIR} && git rev-parse --short HEAD`) : UPSTREAM_COMMIT; }

  // Launches the engine at low priority and waits until it accepts connections.
  async start() {
    if (await canConnect(this.port)) throw new Error(`something is already listening on 127.0.0.1:${this.port}; stop it or use --attach-engine ${this.port}`);
    if (this.backend === 'wsl') this.spawnWsl(); else this.spawnNative();
    for (let i = 0; i < 300; i++) {             // up to 60 s (the first WSL start can be slow)
      if (await canConnect(this.port)) return this.connect();
      if (this.engineGone) throw new Error(`the engine exited during start-up${this.startError ? ` (${this.startError.message})` : ' (see the engine-stderr line above)'}`);
      await sleep(200);
    }
    throw new Error('engine did not start listening within 60 s');
  }

  spawnNative() {
    if (!this.exe) throw new Error('no engine program given');
    // One engine at a time: a full one holds ~27 GB, so a second copy (another bot, another folder, a test) is refused.
    if (WIN) {
      const name = path.basename(this.exe);
      const other = tasklistRows(`IMAGENAME eq ${name}`)[0];
      if (other) throw new Error(`another ${name} is already running (process ${other[1]}). Only one engine fits in memory; stop that one first, or share it with --attach-engine PORT.`);
    }
    // -W: the engine exits as soon as its stdin closes, so if this process ends for any reason (even a crash) the
    // engine goes too and frees its RAM. Not detached, so Windows also ends it with this process (Node keeps its
    // children in a job object that closes with it).
    const args = ['-S', String(this.port), '-d', String(this.depth), '-W', ...this.extraArgs];
    this.engineGone = false; this.startError = null; this.spawned = true;
    this.child = spawn(this.exe, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, cwd: path.dirname(this.exe) });
    this.log('engine-spawn', { exe: this.exe, args });
    this.child.on('error', e => { this.startError = e; this.engineGone = true; });
    this.child.stdin.on('error', () => {});      // EPIPE if the engine went first; nothing to do
    this.child.stderr.on('data', d => { const text = cleanStderr(d.toString()); if (text) this.log('engine-stderr', { text: text.slice(0, 300) }); });
    this.child.on('exit', (code, signal) => { this.log('engine-exit', { code, signal }); this.child = null; this.engineGone = true; });
    // One core, below normal priority, so the PC stays responsive while it thinks.
    if (this.child.pid) try { os.setPriority(this.child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
  }

  spawnWsl() {
    // Watchdog: the engine runs in the background while `cat` waits on our stdin pipe. When this
    // process ends for any reason (even a crash), the pipe closes, cat returns and the engine is
    // killed, so it can never sit on its ~27 GB of RAM by itself.
    // The subshell prints a marker when the engine exits, so a failed start is reported at once.
    const extra = this.extraArgs.map(a => ' ' + shQuote(a)).join('');
    const cmd = `cd ${ENGINE_DIR} || exit 1; (nice -n 10 ./2048b -S ${this.port} -d ${this.depth}${extra}; echo bot2048-engine-exited >&2) & cat > /dev/null; pkill -f '${this.pattern}'; wait`;
    this.engineGone = false; this.startError = null; this.spawned = true;
    this.child = spawn('wsl', wslArgs(cmd), { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    this.child.on('error', e => { this.startError = e; this.engineGone = true; });
    this.child.stdin.on('error', () => {});      // EPIPE if WSL goes away first; nothing to do
    this.child.stderr.on('data', d => {
      let text = d.toString();
      if (text.includes('bot2048-engine-exited')) { this.engineGone = true; text = text.replace(/bot2048-engine-exited/g, ''); }
      text = cleanStderr(text);
      if (text) this.log('engine-stderr', { text: text.slice(0, 300) });
    });
    this.child.on('exit', code => { this.log('engine-exit', { code }); this.child = null; this.engineGone = true; });
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const s = net.connect(this.port, '127.0.0.1');
      s.setNoDelay(true);
      s.once('connect', () => { this.sock = s; resolve(); });
      s.once('error', reject);
      s.on('data', d => this.onData(d));
      s.on('error', e => this.fail(this.lost(`engine socket error: ${e.message}`)));
      s.on('close', () => { this.closed = true; this.closeError = this.lost('engine closed the connection'); this.fail(this.closeError); });
    });
    this.closed = false; this.closeError = null;
  }

  // Connects to an engine that another bot owns. That bot may still be starting it, so keep trying for a while.
  async attach(ms = 60000) {
    const t0 = Date.now();
    for (let tries = 0; ; tries++) {
      try { return await this.connect(); }
      catch (e) {
        if (Date.now() - t0 > ms) throw new Error(`no engine answered on 127.0.0.1:${this.port} within ${Math.round(ms / 1000)} s`);
        if (tries === 0) this.log('engine-attach-wait', { port: this.port });
        await sleep(500);
      }
    }
  }

  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    const s = this.buf.toString('latin1');
    const lf = s.indexOf('\n\n'), crlf = s.indexOf('\r\n\r\n');
    const head = lf >= 0 && (crlf < 0 || lf < crlf) ? lf + 2 : crlf >= 0 ? crlf + 4 : -1;
    if (head < 0) return;
    const m = /content-length:\s*(\d+)/i.exec(s.slice(0, head));
    const len = m ? +m[1] : 0;
    if (s.length < head + len) return;
    this.buf = this.buf.subarray(head + len);
    const w = this.waiter; this.waiter = null;
    if (w) w.resolve(s.slice(head, head + len));
    else this.log('engine-unexpected-reply', { text: s.slice(0, 80) });
  }

  fail(err) { const w = this.waiter; this.waiter = null; if (w) w.reject(err); }

  // The connection is gone. A shared engine (attach) goes away when the bot that started it stops: say so, and mark
  // the error (sharedEngineGone) so that bot can treat it as an ordinary end rather than a failure.
  lost(text) {
    if (this.spawned) return new Error(text);
    const e = new Error(`the shared engine on port ${this.port} stopped (${text}); the bot that started it has probably stopped`);
    e.sharedEngineGone = true;
    return e;
  }

  // The first table lookup of a session can take ~10 minutes (it builds most of the tables in one go),
  // so the hard limit is generous.
  request(path, { slowMs = 30000, maxMs = 60 * 60000 } = {}) {
    if (this.waiter) return Promise.reject(new Error('a request is already in flight'));
    if (!this.sock || this.closed) return Promise.reject(this.closeError || new Error('engine not connected'));
    return new Promise((resolve, reject) => {
      const t0 = performance.now();
      // A slow reply is a table computation, not a hang: warn, keep waiting on the same socket
      // (a second connection would race the first request), and give up only after maxMs.
      const warn = setInterval(() => this.log('engine-slow', { path: path.slice(0, 40), waitedS: Math.round((performance.now() - t0) / 1000) }), slowMs);
      const hard = setTimeout(() => this.fail(new Error(`engine gave no reply in ${maxMs / 60000} min`)), maxMs);
      const done = () => { clearInterval(warn); clearTimeout(hard); };
      this.waiter = { resolve: v => { done(); resolve(v); }, reject: e => { done(); reject(e); } };
      this.sock.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);   // one write, no pipelining
    });
  }

  async move(boardStr) {
    if (!/^[0-9A-G]{16}$/.test(boardStr)) throw new Error(`board the engine cannot read: ${boardStr}`);
    const reply = await this.request(`/move?board=${boardStr}`);
    if (!/^[udlrg]$/.test(reply)) throw new Error(`bad engine reply ${JSON.stringify(reply)}`);
    return reply;
  }

  async reset() {
    const reply = await this.request('/reset');
    if (reply !== 'ok') throw new Error(`reset failed: ${JSON.stringify(reply)}`);
  }

  // Resident memory of the engine process in MB (null if unknown). Looked up at most once a minute: each lookup
  // starts a small program (tasklist, or wsl) and blocks for a moment.
  rssMB() {
    if (this.rssCache && Date.now() - this.rssCache.t < 60000) return this.rssCache.mb;
    let mb = null;
    try { mb = this.backend === 'wsl' ? this.wslRssMB() : this.nativeRssMB(); } catch {}
    this.rssCache = { t: Date.now(), mb };
    return mb;
  }

  wslRssMB() {
    const kb = wslSh(`for p in $(pgrep -f '${this.pattern}'); do awk '/VmRSS/{print $2}' /proc/$p/status; break; done`);
    return kb ? Math.round(+kb / 1024) : null;
  }

  nativeRssMB() {
    const pid = this.child?.pid ?? (this.spawned ? null : WIN ? listeningPid(this.port) : null);
    if (!pid) return null;
    if (WIN) {
      const row = tasklistRows(`PID eq ${pid}`)[0];
      // Only an engine: an attached port may belong to something else, such as WSL's localhost relay.
      if (!row || !/2048/.test(row[0])) return null;
      const kb = +row[row.length - 1].replace(/\D/g, '');   // "27,345,678 K", separators vary by language
      return kb ? Math.round(kb / 1024) : null;
    }
    const m = /VmRSS:\s*(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m ? Math.round(+m[1] / 1024) : null;
  }

  // Closes the socket and, if this object started the engine, ends it, which frees its memory (up to ~27 GB).
  // An engine someone else started is never killed.
  async stop() {
    try { this.sock?.destroy(); } catch {}
    this.sock = null;
    if (!this.spawned) return;
    if (this.backend === 'wsl') {
      try { this.child?.stdin.end(); } catch {}
      try { wslSh(`pkill -f '${this.pattern}'; true`); } catch {}
      try { this.child?.kill(); } catch {}
    } else {
      const child = this.child;               // null once it has exited
      if (child) {
        const exited = new Promise(r => child.once('exit', r));
        try { child.stdin.end(); } catch {}   // -W: closing stdin ends the engine
        const gone = await Promise.race([exited.then(() => true), sleep(3000).then(() => false)]);
        if (!gone) { try { child.kill(); } catch {} await Promise.race([exited, sleep(5000)]); }
      }
    }
    for (let i = 0; i < 25 && await canConnect(this.port); i++) await sleep(200);
  }
}
