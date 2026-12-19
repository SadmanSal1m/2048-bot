// Builds the engine from the vendored upstream source (engine/upstream) plus this project's patches.
//
//   node engine/build.mjs [--out DIR] [--cxx PATH]
//
//   Windows: DIR/2048-engine.exe, built with TDM-GCC (C:\TDM-GCC-64\bin\g++.exe when it exists,
//            otherwise g++ on PATH). Static, so it needs no DLLs beyond those every Windows has.
//   Linux:   DIR/2048-engine, built with g++ the way the upstream makefile builds 2048b.
//   DIR defaults to the repository's dist folder. --cxx (or the CXX variable) picks another compiler.
//
// It runs engine/patch-engine.mjs first, which writes the patched sources to engine/build/src.
// No -march flag, so the result runs on any x86-64 PC.
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { patchEngine } from './patch-engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);
const isWindows = process.platform === 'win32';
const TDM_GXX = 'C:\\TDM-GCC-64\\bin\\g++.exe';

const arg = (name, def) => {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};

function fail(message) {
  console.error(`build: ${message}`);
  process.exit(1);
}

function findCompiler() {
  const chosen = arg('cxx', process.env.CXX);
  if (chosen) return chosen;
  if (isWindows && fs.existsSync(TDM_GXX)) return TDM_GXX;
  return 'g++';
}

// Upstream makefile: g++ -std=c++0x -pthread -Wall -O3 -o 2048b 2048.cc board.cc -DBIG_TUPLES
function compilerArgs(output) {
  const common = ['-std=c++0x', '-pthread', '-Wall', '-O3', '-DBIG_TUPLES', '-o', output, '2048.cc', 'board.cc'];
  if (!isWindows) return common;
  return [
    ...common,
    '-static',                   // libstdc++, libgcc and winpthreads go inside the exe
    '-s',                        // no debug symbols: a smaller exe
    // 64 MB stack reserve for the main thread and every std::thread (address space only; memory is
    // committed as it is used). Building a table recurses deeply; Linux threads get 8 MB, the
    // MinGW default is 2 MB.
    '-Wl,--stack,67108864',
    '-lws2_32',                  // Winsock2; must follow the sources
  ];
}

function main() {
  const outDir = path.resolve(arg('out', path.join(REPO, 'dist')));
  const output = path.join(outDir, isWindows ? '2048-engine.exe' : '2048-engine');
  const cxx = findCompiler();

  // The compiler's own folder goes first on PATH, so its helper programs and DLLs are found.
  const env = { ...process.env };
  if (path.isAbsolute(cxx)) {
    const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
    env[key] = path.dirname(cxx) + path.delimiter + (env[key] ?? '');
  }

  let version;
  try {
    version = execFileSync(cxx, ['--version'], { encoding: 'utf8', env }).split('\n')[0].trim();
  } catch {
    fail(`no C++ compiler found (tried ${cxx}). On Windows install TDM-GCC 64-bit to C:\\TDM-GCC-64, or pass --cxx PATH.`);
  }
  // std::thread and std::mutex need GCC's posix thread model (TDM-GCC's default).
  const verbose = spawnSync(cxx, ['-v'], { encoding: 'utf8', env });
  const threadModel = /Thread model: (\S+)/.exec(`${verbose.stderr}${verbose.stdout}`)?.[1];
  if (threadModel && threadModel !== 'posix') fail(`${cxx} uses the "${threadModel}" thread model; the engine needs "posix"`);

  let src;
  try {
    src = patchEngine().outDir;
  } catch (e) {
    fail(e.message);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const args = compilerArgs(output);
  console.log(`compiler: ${cxx} (${version})`);
  console.log(`in ${src}:\n  ${path.basename(cxx)} ${args.join(' ')}`);
  const t0 = Date.now();
  const run = spawnSync(cxx, args, { cwd: src, env, stdio: 'inherit' });
  if (run.error) fail(run.error.message);
  if (run.status !== 0) fail(`the compiler failed (exit code ${run.status})`);

  const bytes = fs.readFileSync(output);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  console.log(`built ${output}`);
  console.log(`  ${(bytes.length / 1024).toFixed(0)} KB, sha256 ${sha}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

main();
