// Builds dist/2048-bot.exe: the bot as one Windows program (a Node.js single-executable application).
//
//   node tools/build-exe.mjs [--out DIR]       (npm ci first, for esbuild and postject; DIR defaults to dist)
//
// 1. esbuild bundles bot/main.mjs and everything it imports into one CommonJS file (the executable runs CommonJS).
// 2. node --experimental-sea-config turns that file into a blob.
// 3. A copy of the node.exe running this script gets the blob injected (postject), so the result runs on any
//    64-bit Windows PC without Node.js. Its Microsoft signature is removed first: injecting changes the file, and
//    a signature that no longer matches looks worse to virus scanners than none.
// 4. Both programs are checked for this PC's folder names.
// 5. Only then does anything go into DIR: 2048-bot.exe, 2048-engine.exe (the newest of engine/build's and dist's,
//    when DIR has none or an older one), README.txt and licenses\.
// Steps 1-3 work in build/exe, so a build that fails leaves DIR as it was.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const WORK = path.join(ROOT, 'build', 'exe');
const USAGE = 'node tools/build-exe.mjs [--out DIR]   (DIR defaults to dist)';
// Only --out DIR (or --out=DIR): anything else is refused, so a mistyped option never builds into dist by mistake.
function outArg(list) {
  let out = null;
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
    if (a !== '--out' && !a.startsWith('--out=')) { console.error(`Unknown argument "${a}". Usage: ${USAGE}`); process.exit(2); }
    const v = a === '--out' ? list[++i] : a.slice('--out='.length);
    if (!v || v.startsWith('-')) { console.error(`--out needs a folder. Usage: ${USAGE}`); process.exit(2); }
    out = v;
  }
  return out;
}
const OUT = path.resolve(outArg(process.argv.slice(2)) ?? DIST);
// The same folder as build/exe under any spelling (8.3, \\?\, a junction) is refused too, once both exist.
const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const isWork = () => path.relative(WORK, OUT) === '' || path.relative(real(WORK), real(OUT)) === '';
if (isWork()) { console.error('--out cannot be build/exe, where the build works.'); process.exit(2); }
const EXE_NAME = process.platform === 'win32' ? '2048-bot.exe' : '2048-bot';
const EXE = path.join(OUT, EXE_NAME), NEW_EXE = path.join(WORK, EXE_NAME);
const ENGINE = process.platform === 'win32' ? '2048-engine.exe' : '2048-engine';
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const MB = n => (n / 1048576).toFixed(1) + ' MB';
const step = text => console.log(`- ${text}`);

let esbuild, postject;
try { esbuild = await import('esbuild'); postject = await import('postject'); }
catch { console.error('esbuild or postject is missing: run "npm ci" in the project folder first.'); process.exit(1); }

const README_TXT = readme();   // first: a repository address it cannot use stops the build before any work
// Every file that ships from the project must be there before any work, so a release is never left half written.
const LICENSE_SOURCES = {
  'engine-GPL-3.0.txt': path.join(ROOT, 'engine', 'upstream', 'LICENSE'),
  'bot-LICENSE.txt': path.join(ROOT, 'LICENSE'),
  'node-LICENSE.txt': path.join(ROOT, 'tools', 'licenses', 'node-LICENSE.txt'),
  'engine-NOTICE.md': path.join(ROOT, 'engine', 'NOTICE.md'),
};
const TDM = path.join(ROOT, 'tools', 'licenses', 'tdm-gcc');
const NODE_VERSION_FILE = path.join(ROOT, 'tools', 'licenses', 'node-version.txt');
for (const f of [...Object.values(LICENSE_SOURCES), NODE_VERSION_FILE]) if (!fs.existsSync(f)) { console.error(`Missing ${path.relative(ROOT, f)}: the build ships it in licenses\\.`); process.exit(1); }
const tdmFiles = fs.existsSync(TDM) ? fs.readdirSync(TDM) : [];
if (!tdmFiles.length) { console.error(`Missing ${path.relative(ROOT, TDM)}: the TDM-GCC runtime notices that ship in licenses\\.`); process.exit(1); }
fs.mkdirSync(WORK, { recursive: true });
if (isWork()) { console.error('--out cannot be build/exe, where the build works.'); process.exit(2); }

// ---------- 1. bundle ----------
const bundle = path.join(WORK, '2048-bot.cjs');
step('bundling bot/main.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'bot', 'main.mjs')],
  outfile: bundle,
  // esbuild names each module in a comment, relative to this folder: the project's, never the one the build was
  // started from (from C:\ the comments would read Users/<name>/...).
  absWorkingDir: ROOT,
  bundle: true, platform: 'node', format: 'cjs', target: 'node24',
  // bot/paths.mjs is the only module that reads import.meta.url, and only when not running as the executable,
  // so the bundle's empty import.meta is never used.
  logOverride: { 'empty-import-meta': 'silent' },
  logLevel: 'warning',
});

// ---------- 2. blob ----------
// Node stores the "main" path in the blob as given, so give it relative to WORK and run from there: an absolute
// path would put this PC's folder names (the user name among them) inside the program.
const blob = path.join(WORK, 'sea-prep.blob');
fs.writeFileSync(path.join(WORK, 'sea-config.json'), JSON.stringify({ main: '2048-bot.cjs', output: 'sea-prep.blob', disableExperimentalSEAWarning: true, useCodeCache: true }, null, 2));
step(`making the blob with Node ${process.version}`);
execFileSync(process.execPath, ['--experimental-sea-config', 'sea-config.json'], { cwd: WORK, stdio: 'inherit' });

// ---------- 3. executable (in build/exe) ----------
step(`copying ${process.execPath}`);
fs.copyFileSync(process.execPath, NEW_EXE);
if (process.platform === 'win32') removeSignature(NEW_EXE);
step('injecting the blob');
await postject.inject(NEW_EXE, 'NODE_SEA_BLOB', fs.readFileSync(blob), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ...(process.platform === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
});

// ---------- 4. no local paths inside the programs ----------
// A release must not carry this PC's folder names (the Windows user name is part of them). Fail the build, before
// anything is written to DIR, if any of these appears in either program: the project folder, the home folder, the
// project's path below the folder of all users' homes, and the 8.3 short forms of the first two. Each is looked for
// as UTF-8 and UTF-16, with either slash, with backslashes doubled (as in JSON), with spaces as %20 (as in file
// URLs), in any letter case (A-Z; other characters as they are). A hit counts only where the name ends: no letter,
// digit, space, '.', '_', '-' or UTF-8 letter follows, so a short folder such as C:\a is not found inside longer
// words or machine code. The path below the users' folder, which has no drive in front, must also start a name.
// A bare drive root names no one and is not looked for.
const there = path.join(OUT, ENGINE);
const mtime = p => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
// The engine that ships: the newest of engine/build's and dist's, if newer than DIR's own; otherwise DIR's own.
const engineCopyFrom = [path.join(ROOT, 'engine', 'build', ENGINE), path.join(DIST, ENGINE)]
  .filter(p => path.relative(p, there) !== '' && mtime(p) > mtime(there)).sort((a, b) => mtime(b) - mtime(a))[0] || null;
const engineSource = engineCopyFrom || (fs.existsSync(there) ? there : null);
const home = os.homedir(), users = path.dirname(home);
const below = path.parse(users).root === users ? '' : path.relative(users, ROOT);   // '' when home is at a drive root
const places = [ROOT, home];
if (below && below.split(path.sep)[0] !== '..' && !path.isAbsolute(below)) places.push(below);
const short = shortPaths([ROOT, home]);
for (const p of short.paths) if (p && !places.some(q => q.toLowerCase() === p.toLowerCase())) places.push(p);
const needles = [...new Set(places.filter(p => p && path.parse(p).root !== p).flatMap(p => {
  const slash = p.replace(/\\/g, '/');
  return [p, slash, p.replace(/\\/g, '\\\\'), slash.replace(/ /g, '%20')];
}))];
// Lower case for A-Z only, byte by byte, applied alike to the programs and the names, so any other character
// (é, Д, and the bytes that encode them) is compared as it is.
const fold = buf => { const b = Buffer.from(buf); for (let i = 0; i < b.length; i++) if (b[i] >= 0x41 && b[i] <= 0x5a) b[i] |= 0x20; return b; };
const NAME_CHAR = /[a-z0-9 ._-]/, ALNUM = /[a-z0-9]/;
function contains(hay, text, enc) {
  const n = fold(Buffer.from(text, enc)), w = enc === 'utf16le' ? 2 : 1;
  const anchored = /^([a-z]:|[\\/]{2})/i.test(text);                       // starts with a drive or \\server
  const unit = i => (w === 2 ? hay.readUInt16LE(i) : hay[i]);
  for (let at = hay.indexOf(n); at >= 0; at = hay.indexOf(n, at + 1)) {
    if (!anchored && at >= w) { const prev = unit(at - w); if (prev < 0x80 && ALNUM.test(String.fromCharCode(prev))) continue; }
    const end = at + n.length;
    if (end + w > hay.length) return true;
    const next = unit(end);
    if (next < 0x80) { if (NAME_CHAR.test(String.fromCharCode(next))) continue; return true; }   // the name goes on, or ends
    if (w === 2) continue;                                                   // a non-ASCII letter goes on with the name
    // UTF-8: a letter such as é (a valid multi-byte sequence) goes on with the name; any other byte is data.
    if (next >= 0xc2 && next <= 0xf4 && end + 1 < hay.length && (hay[end + 1] & 0xc0) === 0x80) continue;
    return true;
  }
  return false;
}
const shown = f => { const r = path.relative(ROOT, f); return r && r.split(path.sep)[0] !== '..' && !path.isAbsolute(r) ? r : f; };
const leaks = [];
for (const file of [NEW_EXE, engineSource]) {
  if (!file) continue;
  const hay = fold(fs.readFileSync(file));
  for (const s of needles) for (const enc of ['utf8', 'utf16le']) if (contains(hay, s, enc)) leaks.push(`${file === NEW_EXE ? EXE_NAME : shown(file)} contains ${s} (${enc})`);
}
if (leaks.length) {
  try { fs.rmSync(NEW_EXE, { force: true }); } catch {}
  console.error(`\nNot fit to share: ${leaks.join('; ')}.\nNothing was written to ${OUT}.`); process.exit(1);
}
step(`checked: no local folder names inside the programs${short.ok ? '' : ` (without the 8.3 short forms: ${short.why})`}`);
// The home folder's bare name (usually the user name) cannot be looked for across all of 2048-bot.exe: as a word it
// is in node.exe for many names (user, owner, test...). The bundle, the only part made on this PC, should not hold it.
{
  const name = path.basename(home), bundleText = fold(fs.readFileSync(bundle));
  const homeAliases = short.paths.filter(p => real(p).toLowerCase() === real(home).toLowerCase()).map(p => path.basename(p));
  if (name.length >= 3 && [name, ...homeAliases].some(n => contains(bundleText, n, 'utf8')))
    console.warn(`Note: the bundle (build/exe/2048-bot.cjs) contains the word "${name}", the name of your home folder. If it is part of a path or a name, do not share this build.`);
}

// ---------- 5. into DIR: programs, README, licenses ----------
// Each program that will be replaced must be writable first (a running 2048-bot.exe or engine is not), so a lock
// changes nothing in DIR.
let doing = OUT;
try {
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of [EXE, ...(engineCopyFrom ? [there] : [])]) if (fs.existsSync(f)) { doing = f; fs.closeSync(fs.openSync(f, 'r+')); }
  if (engineCopyFrom) { step(`copying ${shown(engineCopyFrom)}`); doing = there; fs.copyFileSync(engineCopyFrom, there); }
  doing = EXE; fs.copyFileSync(NEW_EXE, EXE);
  doing = path.join(OUT, 'README.txt'); fs.writeFileSync(doing, README_TXT.replace(/\n/g, '\r\n'));
  // The license texts that must travel with the programs: the engine's GPL, this project's, and that of the Node.js
  // runtime inside 2048-bot.exe (tools/licenses/node-LICENSE.txt is Node's LICENSE file for the version used here).
  const LIC = path.join(OUT, 'licenses');
  doing = LIC; fs.mkdirSync(LIC, { recursive: true });
  // The engine's list of changes (engine-NOTICE.md, GPL-3.0 section 5a) is among them, and so are the notices of the
  // MinGW-w64 runtime, winpthreads and GCC runtime code that TDM-GCC links statically into 2048-engine.exe (copied
  // from TDM-GCC 10.3 into tools/licenses/tdm-gcc).
  for (const [name, from] of Object.entries(LICENSE_SOURCES)) { doing = path.join(LIC, name); fs.copyFileSync(from, doing); }
  for (const f of tdmFiles) { doing = path.join(LIC, `engine-runtime-${f.replace(/^COPYING\./, '')}`); fs.copyFileSync(path.join(TDM, f), doing); }
  const nodeLicenseVersion = fs.readFileSync(NODE_VERSION_FILE, 'utf8').trim();
  if (nodeLicenseVersion !== process.version) console.warn(`Note: tools/licenses/node-LICENSE.txt is for Node ${nodeLicenseVersion}, but this build uses ${process.version}; replace it with that version's LICENSE file.`);
  step('copied the license texts to licenses\\');
} catch (e) {
  try { fs.rmSync(NEW_EXE, { force: true }); } catch {}
  const locked = ['EBUSY', 'EPERM', 'EACCES'].includes(e.code);
  console.error(`Cannot write ${doing} (${e.code || e.message}).${locked ? ' Is 2048-bot.exe or its engine still running? Close it and build again.' : ''}`);
  process.exit(1);
}
fs.rmSync(NEW_EXE, { force: true });   // 90 MB that the build folder does not need to keep

console.log(`\nBuilt ${EXE} (${MB(fs.statSync(EXE).size)}), version ${pkg.version}.`);
if (fs.existsSync(there)) console.log(`Engine: ${there} (${MB(fs.statSync(there).size)}).`);
else console.log(`No ${ENGINE} yet: build it with "node engine/build.mjs" (it goes into dist)${path.relative(DIST, OUT) ? ', then run this build again' : ''}.`);

// The 8.3 short forms of folders (C:\Users\ABCDEF~1), as Windows gives them to some programs (TEMP is one), from
// Windows PowerShell by its full path (the paths go in through the environment, never into the command text). Also,
// without PowerShell, from TEMP, TMP and the temp folder: a prefix of one that is the same folder under another
// spelling. Folders on a volume without short names come back unchanged. { paths, ok, why }; none on other systems.
function shortPaths(list) {
  if (process.platform !== 'win32') return { paths: [], ok: true };
  const paths = [];
  const sameFolder = (a, b) => { try { return fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase(); } catch { return false; } };
  for (const t of new Set([process.env.TEMP, process.env.TMP, os.tmpdir()].filter(Boolean)))
    for (let p = path.resolve(t); path.dirname(p) !== p; p = path.dirname(p))
      for (const want of list) if (p.toLowerCase() !== want.toLowerCase() && sameFolder(p, want)) paths.push(p);
  try {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = '$f = New-Object -ComObject Scripting.FileSystemObject; foreach ($p in ($env:BOT2048_BUILD_PATHS -split "`n")) { try { $f.GetFolder($p).ShortPath } catch { "" } }';
    const out = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, BOT2048_BUILD_PATHS: list.join('\n') },
    });
    paths.push(...out.split(/\r?\n/).map(s => s.trim()).filter(Boolean));
    return { paths, ok: true };
  } catch (e) { return { paths, ok: false, why: `PowerShell failed (${e.code || 'exit ' + e.status})` }; }
}

// Removes an Authenticode signature (the PE "security directory", which sits at the end of the file), as
// "signtool remove /s" does. Only node.exe's own signature is removed; the program is not re-signed.
function removeSignature(file) {
  const b = fs.readFileSync(file);
  const pe = b.readUInt32LE(0x3c);
  if (b.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error(`${file} is not a Windows program`);
  const opt = pe + 24, magic = b.readUInt16LE(opt);
  const dirs = opt + (magic === 0x20b ? 112 : 96);           // data directories: PE32+ or PE32
  const sec = dirs + 4 * 8;                                    // entry 4: certificate table (offset, size)
  const at = b.readUInt32LE(sec), size = b.readUInt32LE(sec + 4);
  if (!size) return;
  if (at + size !== b.length) throw new Error('the signature is not at the end of node.exe; cannot remove it safely');
  b.writeUInt32LE(0, sec); b.writeUInt32LE(0, sec + 4);
  b.writeUInt32LE(0, opt + 64);                                // checksum: 0 means "not set", fine for programs
  fs.writeFileSync(file, b.subarray(0, at));
  step(`removed node.exe's signature (${size} bytes)`);
}

function readme() {
  const title = `2048 bot ${pkg.version}`;
  return `${title}
${'='.repeat(title.length)}

Plays 2048 in Google Chrome. A local engine chooses every move (macroxue's
2048 AI, search depth 8). It presses real arrow keys and plays standard 2048
only: no undo, no power-ups.

What is in this folder
  2048-bot.exe      the bot. It opens Chrome on the game page and plays.
  ${ENGINE.padEnd(16)}  the engine. The bot starts and stops it by itself.
  README.txt        this file.
  licenses\\         the license texts (see the end of this file).
  Keep all of these together in a folder of their own: the bot writes
  its logs and Chrome profiles there, and counts everything in that
  folder against its disk budget (see "Disk" below).

Start
  Double-click 2048-bot.exe and answer three questions:
    which game:  1) play2048.co  2) play2048.co/classic  3) 2048game.com
                 4) play2048.co and 2048game.com side by side
                 (just press Enter for 1)
    how many games (just press Enter to play until you stop it)
    whether to show the Chrome window (just press Enter for yes)
  The programs are not signed, so the first time Windows may say
  "Windows protected your PC": click More info, then Run anyway. If Smart
  App Control is on, Windows may block unsigned programs with no way to
  allow them, and then the bot cannot run.

  Or run it with options in a terminal opened in this folder, for example:
    .\\2048-bot.exe --site 2048game --games 0
    .\\2048-bot.exe --both --games 0
    .\\2048-bot.exe --help            lists the options
  (PowerShell, the usual terminal in Windows 11, needs the .\\ in front of
  the name; cmd accepts it too.) With options there is no menu, and the
  bot plays one game on play2048.co/classic unless --site and --games say
  otherwise.

  First the engine warms up for about 10 minutes while the board stays
  still. Then the bot plays.

Stop
  Press Ctrl+C in the bot's window, or close the bot's Chrome window.
  Either way the game is recorded, the engine stops and its memory is
  freed. If a stop ever hangs, press Ctrl+C again. With option 4, closing
  the play2048.co window stops both bots; closing the 2048game.com window
  stops only the 2048game.com bot.

Results (in this folder)
  runs\\games.csv          one row per game: score, top tile, moves, minutes
  runs\\<date-time>\\       a log, the moves of each game, final screenshots
                          (the newest 30 screenshots are kept)
  chrome-profile\\         the bot's own Chrome profile, where the sites
                          save the game (chrome-profile-2048game\\ for the
                          2048game.com bot of option 4)

What it needs and uses
  - Windows 10 or 11, 64-bit, and Google Chrome. Without Chrome the bot
    uses Microsoft Edge instead.
  - Internet only for the game page. The bot and engine need nothing else.
  - RAM: the engine builds its lookup tables in memory during the warm-up
    and then uses about 27 GB, so the PC needs 32 GB of RAM or more. The
    tables are never saved to disk; all of it is freed when the bot stops.
    The bot does not check free memory first, so close large programs.
  - CPU: one core for the engine, at below-normal priority.
  - Disk: about 90 MB for the two programs, plus the Chrome profiles
    (about 100 MB each) and logs. The bot counts everything in this
    folder: it will not start if the folder holds more than 950 MB, and
    it stops by itself if the folder grows past that (checked every 30
    minutes while it plays). So do not put the programs in a folder
    such as Downloads or the desktop.

Good to know
  - Only one engine runs at a time. Option 4 (--both) lets two bots share
    it: the play2048.co bot owns the engine, so when it stops (its window
    closed, or its games or time limit reached), the 2048game.com bot
    says that the shared engine has stopped, and stops too.
  - The bot declines the sites' cookie and privacy dialogs in its own
    Chrome profile. On 2048game.com it clicks MORE OPTIONS, then REJECT
    ALL, because the site's own buttons (Keep playing, Try again) do not
    respond while that dialog is open.
  - While a bot plays in a visible window, do not press keys or click in
    its game: the bot would stop.
  - You can minimise the windows. 2048game.com keeps playing minimised,
    but it can only start its next game or refresh its page in a shown
    window, so at those points the bot waits until you restore it.
  - The bot stops by itself at a 131072 tile: the engine cannot read
    boards past 65536.
  - This is for personal experimenting. Do not pass off bot scores as
    your own or submit them to leaderboards, and check each site's terms:
    do not run it where automated play is not allowed.
  - 2048-bot.exe is built on Node.js, so Windows shows it as "Node.js
    JavaScript Runtime" (in Task Manager's Processes tab and in the
    file's Properties; the Details tab shows 2048-bot.exe). It is not
    published by the Node.js project.

Source and licenses
  ${ENGINE} is a modified version of 2048-ai by Hanhong Xue
  (https://github.com/macroxue/2048-ai, commit fee3359), changed by the
  2048-bot project on 19 December 2026 to run on Windows and to serve the
  bot (licenses\\engine-NOTICE.md lists every change). It is licensed under
  the GNU General Public License, version 3 (licenses\\engine-GPL-3.0.txt),
  and comes with no warranty.
${sourceLines()}
  The bot's own code in 2048-bot.exe is under the MIT License
  (licenses\\bot-LICENSE.txt). The bot is a separate program: it starts the
  engine and asks it for moves over a local connection. 2048-bot.exe also
  contains the Node.js runtime (licenses\\node-LICENSE.txt), and
  ${ENGINE} contains runtime code from MinGW-w64, winpthreads and GCC,
  linked in by TDM-GCC (licenses\\engine-runtime-*.txt).

  This project is not affiliated with or endorsed by the game sites,
  Google, Microsoft, the Node.js project or the author of 2048-ai.
`;
}

// The repository in package.json as a web address: the npm forms (OWNER/REPO, github:OWNER/REPO, git+https, ssh,
// git@github.com:...) become https://github.com/OWNER/REPO; any other https address is used as it is.
function repoUrl() {
  const raw = String((typeof pkg.repository === 'object' ? pkg.repository?.url : pkg.repository) ?? '').trim();
  if (!raw) return null;
  const r = raw.replace(/#.*$/, '');                                        // a #readme or #branch part is not wanted
  // OWNER/REPO as GitHub allows them: an owner has no dots (so gitlab.com/x is not taken for one); a repo is not . or ..
  const OR = String.raw`([A-Za-z0-9_-]+)\/(?!\.\.?(?:\.git)?\/?$)([\w.-]+?)(?:\.git)?\/?`;
  const gh = r.match(new RegExp(`^(?:github:)?${OR}$`))
    || r.match(new RegExp(`^(?:git\\+)?(?:https?|ssh|git):\\/\\/(?:[^@/]+@)?github\\.com[/:]${OR}$`, 'i'))
    || r.match(new RegExp(`^git@github\\.com:${OR}$`, 'i'));
  if (gh) return `https://github.com/${gh[1]}/${gh[2]}`;
  // Any other https address, without a final / or .git. A GitHub address with more than OWNER/REPO is not one.
  if (/^(git\+)?https:\/\/\S+$/.test(r) && !/github\.com/i.test(r)) return r.replace(/^git\+/, '').replace(/\/+$/, '').replace(/\.git$/, '');
  console.error(`package.json "repository" is "${raw}": use its web address, such as https://github.com/OWNER/REPO.`); process.exit(1);
}

// Where the source code is: the repository in package.json once it is set, with the tag of this version.
// GPL-3.0 section 6 asks for clear directions to the engine's source when the programs are passed on.
function sourceLines() {
  const url = repoUrl();
  if (!url) {
    console.warn('Note: package.json has no "repository", so README.txt cannot say where the source code is. Set it before building a release to share.');
    return `  The complete source code of the engine and of the bot is in the
  repository these programs came from.`;
  }
  return `  The complete source code of the engine and of the bot, version
  ${pkg.version}, is at ${url}/tree/v${pkg.version}`;
}
