# The engine: origin, license and changes

*In a release this file is `licenses\engine-NOTICE.md`. The paths in it are relative to the `engine/` folder of the 2048-bot source.*

The bot's moves come from **2048-ai** by Hanhong Xue (macroxue), an expectimax search with large lookup tables for the endgame:

- Source: https://github.com/macroxue/2048-ai
- Commit: `fee3359d06cda82cb20a36ce312b06209ca1baad` ("Fix thread memory leak in server mode", 31 July 2023)
- License: GNU General Public License, version 3 ([upstream/LICENSE](upstream/LICENSE))

`upstream/` holds upstream files unchanged:

- the sources the `2048b` program is compiled from: `2048.cc`, `board.cc`, `board.h`, `node.h`, `cache.h`, `plan.h`, `compact_map.h`, `tuple.h`, `tuple_move.h`, `array.h`;
- the upstream `makefile`, with `snake.h` and the three test programs that it lists;
- `LICENSE` and `README.md`;
- two of the author's published result files, `outputs/2048b.d3` and `outputs/2048b.d8` (1,000 games each at search depth 3 and 8). `test-engine.mjs` uses them to check that a build plays the author's games move for move.

The engine this project builds (`dist/2048-engine.exe` on Windows, `dist/2048-engine` on Linux) is a modified version of 2048-ai, and it is licensed under GPL-3.0 too. Its complete source is `upstream/` plus `patch-engine.mjs`, which makes the changes listed below. `build.mjs` is the build script. Anyone who passes the engine on must pass on, or offer, this source with it, under the same license.

Everything in `engine/` is under GPL-3.0, the test scripts included. `test-engine.mjs` tests a built engine. `test-move-table.mjs` checks the bot's 2048 rules (`bot/rules.mjs`) against the engine's own move table, through a JavaScript port of `Board::BuildMoveMap` from `upstream/board.cc`; that port is why it lives here and not in `bot/`.

The bot itself (`bot/`) is a separate program. It starts the engine and asks it for moves over a local HTTP connection, and it contains no engine code.

## Changes (GPL-3.0 section 5a)

The 2048-bot project made all of these changes. `patch-engine.mjs` applies them to a copy of the upstream files in `build/src`, and each one is marked `bot2048 <id>` in the patched source. Every edit must match the upstream text exactly, so a changed upstream file stops the build with an error rather than being patched in the wrong place.

| Date | Id | Files | Change |
|---|---|---|---|
| 19 Dec 2026 | P1 | 2048.cc | The server listens on 127.0.0.1 only, so other computers cannot reach it. |
| 19 Dec 2026 | P3 | 2048.cc | One mutex around all engine work in server mode, so two requests never race on the shared search cache or the lookup tables. |
| 19 Dec 2026 | P4' | 2048.cc | New request `GET /reset`: clears the search cache and answers `ok`. The bot calls it before each game, so every game starts from the same state as a batch-mode game (batch mode clears the cache before each game). |
| 19 Dec 2026 | P6 | tuple.h | The lookup tables (18-27 GB) are never written to disk. Each process builds them in RAM when it first needs them. The moves are the same; only the first lookup is slow (8-9 minutes for the largest table). |
| 19 Dec 2026 | P7 | 2048.cc | Each request is ended at its real length, and a closed or failed connection ends its handler. The original could read the previous request's bytes again. |
| 19 Dec 2026 | P8 | tuple.h | Saved tables are never read either. They are always built in RAM, so no file in the working folder can affect the engine. |
| 19 Dec 2026 | P9 | array.h | `mapped_data` starts as `nullptr`. The original left it unset but compared it in `operator[]`. |
| 19 Dec 2026 | L64 | tuple.h, 2048.cc, plan.h | Table indices and counters are 64-bit (`int64_t`) on every platform. Windows' `long` is 32-bit, and the larger table has 21.8 billion entries. Two `printf` formats that assumed a 64-bit `long` are fixed too. On 64-bit Linux, `long` and `int64_t` are the same type, so nothing changes there. |
| 19 Dec 2026 | WIN | 2048.cc, tuple.h, array.h | Windows port, entirely inside `#ifdef _WIN32`, so Linux still compiles the upstream code. It uses Winsock2 for the server (`WSAStartup`, `SOCKET`, `recv`/`send`/`closesocket`; it links `ws2_32`), and `SO_EXCLUSIVEADDRUSE` instead of `SO_REUSEADDR`, so a second engine cannot take over the port of a running one. `_getch` (conio) replaces termios for the interactive mode. Saved-table loading and saving are compiled out, because Windows has no `mmap`; this project never uses them anyway (P6, P8). An `accept` that fails because the client has already gone is ignored. |
| 19 Dec 2026 | W | 2048.cc | New flag `-W`: the engine exits as soon as its standard input reaches end-of-file. The bot starts the engine with a pipe on its stdin and never writes to it. When the bot ends for any reason, a crash or a forced kill included, the pipe closes and the engine exits at once, which frees its memory. |

The search itself is unchanged. In server mode it uses no random numbers, so the Windows and Linux builds choose the same moves. `rand()` runs only in batch mode, where it places the new tiles. Windows' `rand()` is not glibc's, so batch games on Windows differ from the author's published ones. To check a build, `test-engine.mjs` plays the published games through the server instead, and places the tiles with `glibcRand()` from `bot/rules.mjs`, which gives the same numbers as glibc's `rand()`.

## Build and test

```
node engine/build.mjs [--out DIR] [--cxx PATH]     builds DIR/2048-engine.exe (default DIR: dist)
node engine/test-engine.mjs                        smoke test, about 5 s
node engine/test-engine.mjs --watchdog             kills the engine's parent; the engine must exit by itself
node engine/test-engine.mjs --replay 2001 --depth 3
      replays the author's published game for seed 2001 through the server and compares it
      (needs about 28 GB of RAM and refuses to start with less than 30 GB free;
      about 10 minutes at depth 3, 17 at depth 8)
node engine/test-move-table.mjs                    the bot's rules against the engine's move table
                                                   (no engine program needed; npm test runs it)
```

The smoke and watchdog tests start the full engine (without `-T`), but every board they send holds only 2s and 4s, so the engine never builds its big lookup tables. In one smoke run on Windows the engine's peak working set was 438 MB.

Results on 19 Dec 2026 (Windows 11, 6-core desktop PC with 64 GB of RAM; 978 KB exe built with TDM-GCC 10.3). Both published games for seed 2001 came out exactly as published: same number of moves, score, top tile and final board. Memory is in GB as Windows counts them (1 GB = 1,024 MB).

| Depth | Moves | Score | Top tile | Final board | Time | Table build | After the build | Peak RAM |
|---|---|---|---|---|---|---|---|---|
| 3 | 21,588 | 616,152 | 32768 | identical | 9.8 min | 470 s, at move 683 | 181 moves/s, median 0.07 ms | 26.3 GB working set, 27.1 GB committed |
| 8 | 14,880 | 387,208 | 16384 | identical | 16.6 min | 521 s, at move 267 | 31.1 moves/s, median 5.1 ms | 26.3 GB working set, 27.1 GB committed |

At the end of both Windows replays, with its tables built, the engine exited 1.1 s after its stdin was closed (1,056 and 1,063 ms, by the `-W` watchdog, not killed), and no engine process was left.

The Linux build from the same patches passes the smoke and watchdog tests. When its parent was killed, it exited within 0.1 s, even in the middle of a table build.

On Windows, `build.mjs` uses TDM-GCC 10.3 (64-bit, posix threads) from `C:\TDM-GCC-64`. It runs `g++ -std=c++0x -pthread -Wall -O3 -DBIG_TUPLES 2048.cc board.cc -static -s -Wl,--stack,67108864 -lws2_32`, which makes a single exe that needs only DLLs every Windows has (`KERNEL32`, `msvcrt`, `WS2_32`). On Linux it runs `g++` with the upstream makefile's flags. Neither uses `-march`, so the engine runs on any x86-64 PC.

## Command line

```
2048-engine -S PORT -d DEPTH -W
```

- `-S PORT`: HTTP server on 127.0.0.1:PORT. `GET /move?board=<16 characters>` answers `u`, `l`, `r` or `d`, or `g` when no move is left. The board is listed row by row from the top left, one character per cell: `0` for empty, and `1`-`9`, `A`-`G` for the tiles 2 to 65536. `GET /reset` answers `ok`. Replies have bare-LF headers. One request at a time is served.
- `-d DEPTH`: search depth (the bot uses 8).
- `-W`: exit when stdin reaches end-of-file. Use it only with a pipe on stdin that is never written to.

Other upstream flags (batch mode, `-i`, `-v`, `-I`, `-L` and so on) work as upstream describes in `upstream/README.md`.
