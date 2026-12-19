// Where the bot keeps its files and where it finds Chrome and the engine.
//
// Run from source (node bot/main.mjs or node bot/bridge.mjs): logs go to bot/runs and Chrome profiles to the project
// folder, as before. Run as the single executable (2048-bot.exe, a Node single-executable application): everything
// goes next to the .exe, so the folder it sits in is self-contained.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSea } from 'node:sea';

export const SEA = isSea();

// The source folder (bot/). Null inside the executable: its CommonJS bundle has no import.meta, so this is the
// only place that reads import.meta.url, and only when running from source.
export const SRC_DIR = SEA ? null : path.dirname(fileURLToPath(import.meta.url));

// Base folder for chrome-profile*/ (and, in the executable, runs/).
export const BASE = SEA ? path.dirname(process.execPath) : path.dirname(SRC_DIR);
export const RUNS = SEA ? path.join(BASE, 'runs') : path.join(SRC_DIR, 'runs');
export const PROFILE = path.join(BASE, 'chrome-profile');
export const PROFILE_2048GAME = path.join(BASE, 'chrome-profile-2048game');

// The project folder when it can be guessed: the parent of bot/ from source, the parent of dist/ for the executable.
const PROJECT = SEA ? path.dirname(BASE) : BASE;

// The command that starts another copy of this program with the given arguments (the launcher's option 4).
export function selfCommand(args) {
  return SEA ? { file: process.execPath, args } : { file: process.execPath, args: [path.join(SRC_DIR, 'main.mjs'), ...args] };
}

const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };

// Chrome, or another Chromium browser given with --chrome. Throws a readable error when none is found.
// Microsoft Edge speaks the same debugging protocol and takes the same switches (tested with Edge 159), and every
// Windows 10 and 11 PC has it, so it is the fallback when Chrome is not installed.
export function findChrome(explicit) {
  if (explicit) {
    if (!isFile(explicit)) throw new Error(`--chrome ${explicit}: no such file`);
    return explicit;
  }
  const c = [], edge = [];
  if (process.platform === 'win32') {
    const e = process.env;
    for (const base of [e.ProgramFiles, e['ProgramFiles(x86)'], e.LOCALAPPDATA, 'C:\\Program Files', 'C:\\Program Files (x86)']) {
      if (!base) continue;
      c.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      edge.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    c.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'])
      for (const dir of ['/usr/bin', '/usr/local/bin', '/snap/bin', '/opt/google/chrome']) c.push(path.join(dir, name));
  }
  const found = c.find(isFile);
  if (found) return found;
  const fallback = edge.find(isFile);
  if (fallback) { console.log('Google Chrome was not found, so the bot uses Microsoft Edge.'); return fallback; }
  throw new Error('Google Chrome was not found. Install it from https://www.google.com/chrome/ or give its path with --chrome PATH.');
}

// The engine program for the native backend: --engine PATH, else next to this executable, else <project>/dist,
// else <project>/engine/build. Throws a readable error listing where it looked.
export const ENGINE_EXE = process.platform === 'win32' ? '2048-engine.exe' : '2048-engine';
export function findEngineExe(explicit) {
  if (explicit) {
    if (!isFile(explicit)) throw new Error(`--engine ${explicit}: no such file`);
    return path.resolve(explicit);
  }
  const dirs = [...(SEA ? [BASE] : []), path.join(PROJECT, 'dist'), path.join(PROJECT, 'engine', 'build')];
  const c = dirs.map(d => path.join(d, ENGINE_EXE));
  const found = c.find(isFile);
  if (!found) throw new Error(`the engine (${ENGINE_EXE}) was not found. Put it next to the bot, or give its path with --engine PATH. Looked in:\n  ${c.join('\n  ')}`);
  return found;
}
