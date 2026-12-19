# bot/: developer notes

This folder is the bot: Node.js code that drives Chrome over the DevTools protocol, reads the game through a small adapter injected into the page, asks the engine for each move and presses real arrow keys. The engine is macroxue's 2048-ai (`2048b`, GPL-3.0), patched and built for Windows from `../engine/` (see `../engine/NOTICE.md`). Users get both as `2048-bot.exe` and `2048-engine.exe`, built into `dist/` (or, for a release, into the folder given to `tools/build-exe.mjs --out`, such as `build/2048-bot-1.0.0/`); the project README (`../README.md`) covers that side.

Everything below was read from the code. If the code and this file disagree, the code is right and this file needs fixing.

## Modules

| File | What it does |
|---|---|
| `main.mjs` | The launcher, and the entry point of `2048-bot.exe`. With no options in a console it shows a menu (1 play2048.co, 2 play2048.co/classic, 3 2048game.com, 4 the first and third side by side; then the number of games; then window or no window). `--both` runs two bots that share one engine. `--help` and `--version` (from `package.json`). Any other options: it imports `bridge.mjs` in the same process, so `node bot/main.mjs --site 2048game` is the same as `node bot/bridge.mjs --site 2048game`. |
| `bridge.mjs` | The bot. Starts or attaches to the engine, launches Chrome, injects the site adapter, runs the engine self-test and warm-up, then plays: reads the board, asks the engine, presses the arrow key, checks the result. Writes the logs and `games.csv`. |
| `sites.mjs` | One adapter per website (`SITES`: `play2048`, `classic`, `2048game`) and `onSite(site, url)`. The adapter's page script reports the game state; the rest of the adapter says which buttons to press and how. See "Site adapters" below. |
| `engine.mjs` | `Engine`: starts the engine (native `2048-engine.exe`, or the Linux build in WSL Ubuntu), talks to it over one TCP connection, reads its memory use, and stops it. Only an engine it started is ever stopped. |
| `paths.mjs` | Where files go and where programs are found, for both ways of running (source or the exe). `findChrome()`, `findEngineExe()`, `selfCommand()`. |
| `lock.mjs` | `takeLock(file, busy)`: a lock file holding the owner's process id. A lock left by a process that is no longer running is taken over, and so is an empty or garbled lock file. A process this one may not signal (`EPERM`, for example a bot running as administrator) counts as running. Returns a release function that deletes the file only if it still holds this process's id. |
| `rules.mjs` | The 2048 rules model shared by the bot and the testers: `slide`, `afterstate`, `legalMoves`, `spawnedRank`, the score identity (`tileSum`), the engine's board string (`boardString`), the engine's spawn rule (`spawnLikeEngine`) and glibc's `rand()` algorithm, written to give the same numbers (`glibcRand`). |
| `test-rules.mjs` | Unit tests for `rules.mjs`, no engine and no browser: hand-worked cases, then a second copy of the textbook rule. `npm test` runs it, then `../engine/test-move-table.mjs`, which checks `rules.mjs` against the engine's own move table (see "Tests"). |
| `sim.mjs` | Offline tester: replays the engine author's published games through the engine, with no browser, and compares moves and score. Needs the full engine (~27 GB of RAM). |
| `test-sites.mjs` | Check of the 2048game.com adapter against the site's own game code, without a browser or engine. It downloads the site's current scripts, so it needs the internet. `npm run test:sites` runs it. |
| `play.cmd` | Runs `main.mjs` from source on Windows and passes its arguments through. |
| `runs/` | Logs from runs started from source (git-ignored). |

## Running from source

Needs Windows 10 or 11 (64-bit), Node.js 24 or later, Google Chrome (Microsoft Edge is used if Chrome is missing) and the engine program. Running from source needs no npm packages; `npm ci` is only for building the exe (esbuild, postject). Build the engine with `node engine/build.mjs` (TDM-GCC 10.3 in `C:\TDM-GCC-64`, or `g++` on PATH); it writes `dist/2048-engine.exe`. A full-strength engine needs a PC with 32 GB of RAM or more (see "Engine" below).

From the project folder:

```
node bot/main.mjs                           menu (in a console)
node bot/main.mjs --both --games 0          play2048.co and 2048game.com side by side, one engine
node bot/bridge.mjs --site 2048game         one game on 2048game.com
node bot/bridge.mjs --games 0 --headless    play until Ctrl+C, no window
bot\play.cmd [options]                      the same as node bot/main.mjs [options]
npm test                                    rules model and engine move table tests
```

`bridge.mjs` has no `--help` (use `node bot/main.mjs --help`). It refuses an option name it does not know ("Unknown option", exit code 2), so a misspelt option such as `--max-minute` cannot silently drop a limit. It also refuses a word that does not start with `--` and is not the value of the option before it ("Unexpected argument", exit code 2), so `-games 3` is not quietly ignored. Both messages end with "(see node bot/main.mjs --help)" when `bridge.mjs` is run directly, and with "(see --help)" through `main.mjs` or the exe. The `start` event in `events.jsonl` records the options the bot actually used.

For a quick check that does not need 27 GB, give the engine its `-T` option: it then runs without its large tuple tables (upstream's Snake Chain training mode, see `engine/upstream/README.md`) and plays weaker. In test runs on 19 December 2026 it was ready within a second and used about 0.6 GB at that point. Use a scratch profile so the run does not resume the game saved in the normal profile:

```
node bot/bridge.mjs --site classic --headless --engine-args "-T" --no-warmup --games 1 --max-minutes 5 --profile <scratch folder>
```

Such a run still adds a row to `bot/runs/games.csv`.

### bridge.mjs options

Each option is read once from the command line (the first occurrence wins). The arguments are walked in order: an option name that is not in the table below exits with code 2 (the check uses the lists `VALUE_OPTS` and `FLAG_OPTS` at the top of `bridge.mjs`), and so does any word that is neither an option name nor the word just after an option that takes a value. An option that takes a value exits with code 2 if the value is missing or starts with `--`; a numeric option also if the value is not a number of at least its minimum: 1 for `--depth`, `--pace`, `--port`, `--attach-engine` and `--cdp`, 10 for `--reload-mb`, 0 for `--games` and `--max-minutes`. `--depth`, `--games`, `--port`, `--attach-engine` and `--cdp` must be whole numbers, and the three ports at most 65535. `--keep-browser` with `--headless`, an unknown `--site` and a `--window` that is not four numbers also exit with code 2. All of this is checked before the bot starts anything.

| Option | Default | Meaning |
|---|---|---|
| `--site NAME` | `classic` | `play2048` (play2048.co/), `classic` (play2048.co/classic) or `2048game` (2048game.com). Anything else exits with code 2. |
| `--depth N` | `8` | Engine search depth (a whole number, 1 or more), passed to the engine as `-d`. Also written to `games.csv`. With `--attach-engine` the engine already has its depth, so this only labels the rows. |
| `--games N` | `1` | Stop after N games end in game over (a whole number). `0` = no limit. |
| `--max-minutes N` | `0` | Stop after N minutes, counted from the moment the bot starts (the warm-up counts). Checked before each move, and every 2 s while the bot waits for a minimised `needsVisible` window to be shown again (`waitVisible()`). `0` = no limit. |
| `--pace N` | `60` | At most N key presses per second (minimum 1; values above 200 are cut to 200). |
| `--port N` | `20480` | Port for an engine this bot starts (127.0.0.1 only; 1-65535). |
| `--attach-engine N` | none | Use an engine already listening on 127.0.0.1:N (1-65535), started by another bot. Waits up to 60 s for it to answer. Takes no engine lock and never stops that engine. When that engine goes away (its bot has stopped), this bot stops too, in order and with exit code 0: it learns of it from its next engine request, or with `--both` from the launcher as soon as the first bot exits (see "Engine"). |
| `--no-warmup` | off | Skip the warm-up game. The first real move then waits while the engine builds its tables (about 10 minutes at full size). |
| `--cdp N` | `9361` | Chrome's remote debugging port (1-65535). Each bot takes `cdp-<port>.lock` in the runs folder, so a second bot on the same port is refused (it would attach to the first bot's Chrome and take over its tab). If a browser not started by a running bot already answers on this port, the bot uses that browser and does not close it at the end. |
| `--profile DIR` | `chrome-profile` in the base folder | Chrome profile folder (resolved against the current folder). The profile keeps the site's saved game, so the next run resumes it. |
| `--keep-browser` | off | Leave Chrome open at the end. Not allowed with `--headless`. |
| `--front` | off | Bring the tab to the front once, when the bot takes it over. Off by default so the bot never takes focus. |
| `--headless` | off | Chrome with no window (`--headless=new`). If Chrome goes away the bot exits with code 1 (with a window, closing it is a normal stop, code 0). |
| `--window x,y,w,h` | `40,40,1400,1000` | Chrome window position and size. Must be four numbers. With `--headless` only the size is used. |
| `--reload-mb N` | `400` | When the game page's JavaScript heap passes N MB (minimum 10) at a health check, reload the page at the top of the next pass of the main loop, once the last move has been checked and only while the state is `playing`. The same game must come back, with the same game id, move count, score and board, or the bot stops (exit code 1). If the page has not attached again within 30 s, the main loop recovers it (another reload or navigation, counted as a recovery) and then compares the game that comes back with the one before the planned reload (`pendingReload`, `checkReloaded()`). On a `needsVisible` site (2048game.com) a minimised window is not reloaded: a later health check asks again once it is shown. |
| `--engine X` | `native` | `native`: `2048-engine.exe` found by `findEngineExe()`. `wsl`: the Linux build inside WSL Ubuntu. Anything else: the path of an engine program. Not needed with `--attach-engine`. |
| `--engine-args "..."` | none | Extra engine flags, split on spaces and added to the engine's command line, for tests (for example `"-T"`). |
| `--chrome PATH` | found | The browser program. By default Chrome from `%ProgramFiles%`, `%ProgramFiles(x86)%` or `%LOCALAPPDATA%`, else Microsoft Edge from the same places. |

`main.mjs` adds: `--both`, `--menu` (show the menu; other options given are added for the bot), `--cdp2 N` (default 9362) and `--profile2 DIR` (default `chrome-profile-2048game` in the base folder) for the second bot of `--both`, `--help` (also `-h`, `/?`) and `--version`.

With `--both`, the launcher sets `--site`, `--window` and `--attach-engine` itself and ignores those if given. The first bot (play2048.co, left half of the primary screen's working area) gets `--cdp`, `--profile` and `--port` and owns the engine. The second bot (2048game.com, right half) starts once that engine accepts connections (it waits up to 2 minutes), with `--attach-engine <port> --no-warmup --cdp <cdp2> --profile <profile2>`. All other options go to both. When the first bot exits, the launcher writes `engine-gone` (not `stop`) to the second. The first bot stops its engine at the start of its own stop, though, so a second bot that is playing usually learns of it from its engine first: its next engine request fails, it logs `shared-engine-gone`, says that the shared engine has stopped, and stops in order with exit code 0 (see "Engine"). The `engine-gone` that comes later then finds it already stopping and changes nothing. A second bot that makes no engine request in that time, for example one waiting for its minimised window to be restored, stops on the `engine-gone`: it logs `shared-engine-gone`, says "The bot that started the shared engine has finished, so this bot stops too." and stops in order with exit code 0. So the second bot ends with exit code 0 whatever it is doing, unless it was already stopping for another reason (a Ctrl+C, a failed check), which keeps its own exit code. The launcher exits with the first non-zero exit code of its bots, in the order play2048.co, 2048game.com, else 0. `--both` refuses to start if something already listens on the engine port.

The launcher's own exit codes: 0 for `--help` and `--version`; 1 when the launcher itself cannot start the bots (its own `Cannot start:` message, for example something already listening on the engine port with `--both`; a bot's `Cannot start:` for a missing Chrome or engine program is that bot's exit code 2); 2 for a mistake in the options with `--both` or menu option 4 (see below), when the menu gets no answer, or when it is started with no options and no console to show the menu in; 130 for Ctrl+C while the menu is asking its questions (nothing has started then, and a double-clicked window closes at once); otherwise its bot's exit code, or with `--both` the rule above.

The launcher runs menu and `--both` bots as child processes without a console of their own (`BOT2048_CHILD=1`), passes their output through (with a `[play2048.co]` or `[2048game.com]` prefix for `--both`) and talks to them through their stdin, one word per line (`tell()` in the launcher, `listenForStop()` in the child): `stop` acts like Ctrl+C in the bot's own window, and `engine-gone` tells the second bot of `--both` that the first has exited (above). `stopBot()` writes `stop` to a bot once, and a second time only when forcing, so asking again does not force a stop by accident. First Ctrl+C: the launcher prints "Stopping (Ctrl+C)... Press Ctrl+C again to force it." and asks each bot to stop (with `--both`, the second bot first and the engine owner 1 s later, or at once if the second bot has not started yet). A bot that is not stopping yet stops in order; one that is already stopping on its own prints "Already stopping." and finishes that stop with its own exit code. Second Ctrl+C: "Forcing stop.", and another `stop` to each running bot, which forces its stop (see the forced stop under "Checks and stops"). With `--both`, a second Ctrl+C within 1 s of the first, before the engine owner has had its first `stop`, cancels the 1 s timer and sends that bot both at once, so it is forced too. Third: the child processes are killed. Without a console (stdin a pipe, as in tests), a `stop` line on the launcher's stdin does what Ctrl+C does, also after the menu has read its answers from that pipe. A child bot also stops in order, once, when its stdin closes before any `stop` came (the launcher has gone).

When you add a `bridge.mjs` option, add it to `VALUE_OPTS` or `FLAG_OPTS` at the top of `bridge.mjs` (otherwise the bot refuses it as unknown), to the list of the same name in `main.mjs`, and to `HELP` in `main.mjs`. `--both` (and menu option 4) parse the options with `main.mjs`'s lists, which also hold the launcher's own (`--both`, `--menu`, `--cdp2`, `--profile2`): an unknown option, a stray word, or a missing value (or one that starts with `--`) is refused there with the bot's messages and exit code 2, before anything starts. The launcher checks every copy of a repeated option for a missing value, the bot only the first copy, so `--games 3 --games` is refused with `--both` but not by the bot alone; and after an option whose value is missing the two can name different mistakes (`--profile --games 3`: "--profile needs a value" from the launcher, "Unexpected argument "3"" from the bot). The launcher checks the two ports it uses itself, `--port` and `--cdp2` (a whole number from 1 to 65535, with the bot's message and exit code 2); the other numbers are checked by the play2048.co bot as it starts (exit code 2, before it starts anything, and the 2048game.com bot is then never started). With `--menu`, the given options go through the same check before the questions are asked, and `--menu --both` is refused (exit code 2). With `--both`, too, the first copy of a repeated option is the one used, by the launcher (for the engine port it waits on and passes to the second bot) and by the bots alike.

## Engine

`engine.mjs` starts the native engine as `2048-engine.exe -S <port> -d <depth> -W [--engine-args]`, in the program's own folder, at below-normal priority, with a pipe on its stdin. `-W` (one of this project's engine patches) makes the engine exit as soon as its stdin closes, so it goes away with the bot even after a crash or a kill. On Windows, `start()` refuses while any process with the same program name (normally `2048-engine.exe`) is running, wherever it was started from (checked with `tasklist`), and fails if the port is already in use or the engine does not listen within 60 s.

The WSL route (`--engine wsl`) is the earlier setup and is kept for comparison. It runs `nice -n 10 ./2048b -S <port> -d <depth>` in `~/bot2048/2048-ai` inside the WSL distribution named `Ubuntu`, with `cat > /dev/null` on stdin as the watchdog, so it needs that patched Linux build in place.

Protocol: HTTP/1.1 GET on one persistent TCP connection to 127.0.0.1, one request at a time. The replies use bare LF line ends, which Node's `http` module rejects, so they are parsed by hand.

- `/move?board=<16 characters>` answers `u`, `d`, `l`, `r` or `g` (game over). The board is row-major, row 0 at the top, one character per cell: `0` empty, `1`-`9` and `A`-`G` for ranks 1-16 (tile 2^rank, so `G` is 65536).
- `/reset` answers `ok` and clears the engine's search cache. The bot sends it after the self-test, after the warm-up and at each new game.

A reply slower than 30 s is logged as `engine-slow` every 30 s; no reply in 60 minutes is an error. The first table lookups of a session build about 27 GB of tables in RAM, which takes about 10 minutes; the warm-up exists to get that done before the real game. The tables are never written to disk. `rssMB()` reads the engine's memory at most once a minute (`tasklist` on Windows).

An attached engine (`--attach-engine`) belongs to another bot and goes away when that bot stops. `Engine.lost()` then words a socket error or close as "the shared engine on port N stopped (...); the bot that started it has probably stopped" and marks the error `sharedEngineGone`. That happens whether the connection goes during a request or between two: after a close, the next request fails with the same error (`closeError`). `bridge.mjs` treats that error as an ordinary end: it logs `shared-engine-gone`, prints "The shared engine has stopped (the bot that started it has probably finished, or the engine failed), so this bot stops too." and stops in order with exit code 0. A bot that makes no engine request does not learn of the close. With `--both` the launcher covers that: when the first bot exits it writes `engine-gone` to the second bot's stdin, which `main.mjs` turns into the process event `bot2048-engine-gone`; if the bot is not already stopping (and uses `--attach-engine`), it logs `shared-engine-gone`, prints "The bot that started the shared engine has finished, so this bot stops too." and stops in order with exit code 0. A connection lost to an engine this bot started is still an error (exit code 1).

Ports: the bot's engine 20480, `sim.mjs` 20481, `engine/test-engine.mjs` 20490; Chrome debugging 9361, and 9362 for the second bot of `--both`.

## What a run does

1. Checks the options, finds Chrome and the engine program (exit code 2 if either is missing), creates `runs/<date-time>/` and opens `events.jsonl`.
2. Takes `cdp-<port>.lock` (one bot per Chrome debugging port) and, unless `--attach-engine`, `bot.lock` (one engine user at a time, shared with `sim.mjs`).
3. Refuses to start if the base folder is over the disk budget (950 MB).
4. Starts its engine, or attaches to one.
5. Launches Chrome with its own profile: no sync, background networking or component updates, a 32 MB cache, and no background throttling, so the page keeps running when covered or minimised. Chrome's on-device AI model downloads (about 46 MB per profile, fetched even with background networking off) are sent nowhere: `--optimization-guide-service-get-models-url=https://127.0.0.1:9/` and a `--host-resolver-rules` entry that maps `optimizationguide-pa.googleapis.com` to nothing. The URL must be https: with an http one, Chrome 159 crashed about 10 s after start. The profile's model folder (`optimization_guide_model_store`) is deleted just before the launch. Or, if a browser already answers on the debugging port, attaches to it (and then neither touches the model folder nor closes that browser).
6. Picks the tab: refuses if more than one tab of the site is open (tabs share one saved game), else uses the site's tab or the first tab.
7. Injects the adapter and opens the game page. The adapter must attach and report a state within 30 s.
8. Engine self-test: four boards with exactly one legal move each must get that move. A wrong answer means the board or the directions are mirrored.
9. Warm-up, unless `--no-warmup`: up to 1,000 moves of an offline game (the engine's own spawn rule, glibc `rand()` seed 2001), then `/reset`.
10. If the page is attached, waits 1.5 s and declines the site's consent dialog if one is showing (`consentReject`). Then it prints "Playing:" and plays. A stop that has begun by the end of that pause (a Ctrl+C during the warm-up or the pause, say) ends the start-up there at the latest: no consent click, no "Playing:" line, and no `consent-error` from a page that is closing.

Each pass of the main loop: stop if `--max-minutes` is reached; recover if the page is not attached or not on a game path; if a planned reload's page came back late (through that recovery), compare its game with the one before the reload; on game over record the game, then (unless `--games` is reached, which stops the bot) wait until a `needsVisible` window is shown (`--max-minutes` still applies while it waits), clear the consent dialog and press "new game"; on the win screen clear the consent dialog and press "keep going"; on a new game id start a new record and reset the engine; check the last move; stop at a 131072 tile; do a planned reload if one is due (`--reload-mb`); ask the engine; stop if the page's move count changed in the same game while the engine thought (a move the bot did not make), or look again if the page is no longer attached or shows another game or state; wait out the rest of the `--pace` gap since the last key and make the same check again; press the key; wait up to 1 s for the page to register it. Every minute it checks the page's memory, DOM size, dialogs and consent dialog; every 30 minutes the disk and the model folder (`background-download` if Chrome fetched models anyway); every 30 s it prints a progress line. These periodic checks run after a key press, so they pause while the bot is not moving.

## Checks and stops

Rules the bot keeps (the code paths are `key()`, `pressControl()` and the adapters):

- Moves are real arrow key presses sent through the DevTools input API. The only other key it sends is Enter, on a button it has focused (the `focus-enter` control below). It never sends Undo, power-up, N, R, Escape or digit keys, and never clicks by screen coordinates.
- It never calls the game's move functions and never reads or influences the game's random numbers. The adapters report only the board, score, move count, state, a game id and the page path.
- "Keep going" and "new game" use the page's own buttons. If a button does not work, the adapter's fallback calls the handler that button runs, and the log records which one worked. The new-game fallbacks refuse unless the game is over. Before pressing either, the bot declines a consent dialog if one is showing (`clearConsent()`): 2048game.com ignores clicks on its buttons while its dialog is open. In the long games of 19 December the fallbacks did the work on both sites; that was before `focus-enter` waited for the focus to stay and before the 2048game.com dialog was declined. In the short test runs since, the buttons worked every time (see "What has been run").
- It never presses Undo or a power-up on play2048.co; at game over it only uses "Play Again".

Checks while playing:

- After each move the page must show the same game, with the move count one higher, and a board equal to the predicted board after that move plus exactly one new 2 or 4 in a cell that was empty. Anything else is a `desync` and the bot stops rather than play on a board it does not understand.
- Score identity: score = sum over tiles of 2^r x (r - 1), minus 4 for every 4 that appeared. Checked after every move, and used to work out the number of 4s at the start of a game and after every recovery (it must be a whole, non-negative number).
- The engine's answer must be a legal move. `g` while moves remain is an error.
- If the page's move count changes in the same game after the bot read the board and before its own key press, someone else made a move (a key pressed in the bot's window): the bot stops with "move N was not made by the bot (were keys pressed in its game window?)". It checks when the engine answers and again after the `--pace` pause, just before the key press, so that its key goes to the board the engine was asked about. A key from outside that lands at about the same moment as the bot's own stops it too: with the same message if the move count went up by 2 or more, otherwise (one move, but not the predicted board) with "desync at move N: the page's board is not the predicted one (were keys pressed in its game window?)". Any other change before the key press (a new game, a new state, the page no longer attached) drops the answer, and the loop looks again.
- At a tile above 65536 (131072) the bot stops: the engine cannot read such boards.
- A planned reload (`--reload-mb`) must bring back the same game id, move count, score and board, also when the page comes back only after more than 30 s, through a recovery.

Recovery, when the page is not attached, has left the game path, or a key was not registered within 1 s: close a blocking dialog with the adapter's `closeModal` controls; take keyboard focus back from an ad's iframe (up to 6 times a game); otherwise reload the game page, or navigate back to it, and wait up to 30 s for the adapter. JavaScript dialogs are dismissed and logged. A renderer crash is treated as a page that is not attached.

| Stop | Exit code |
|---|---|
| `--games` reached, `--max-minutes` reached (also while waiting for a minimised window), a 131072 tile, disk budget reached while playing, the Chrome window closed, the shared engine gone (`--attach-engine`: the bot that started it has stopped; with `--both`, also the launcher's `engine-gone` when the first bot exits) | 0 |
| Any failed check: desync, score identity, a move in the bot's game that the bot did not make (seen when the engine answers, after the pause just before the bot's key press, or as a move count 2 or more higher after the bot's key), engine self-test, an illegal or wrong engine answer, stuck on the win screen (more than 3 tries), no new game possible, more than 20 recoveries or more than 20 unregistered keys in one game, the page not back within 30 s of a reload, a planned reload that brings back a different game, an adapter that cannot read the page, an unexpected game state, more than one game tab open, Chrome not opening its debugging port within 20 s, a lock held by another live process, over the disk budget at start, the engine this bot started failing to start, closing its connection or not answering within 60 minutes, no engine answering within 60 s for `--attach-engine`, Chrome lost with `--headless`, any other unexpected error | 1 |
| A bad option (an unknown option name, a word that is neither an option nor an option's value, a missing value, a number out of range or not whole where a whole number is needed, an unknown `--site`, a `--window` that is not four numbers, `--keep-browser` with `--headless`), Chrome or the engine program not found | 2 |
| Ctrl+C, `stop` on stdin from the launcher, or the launcher gone (stdin closed before any `stop`). If the bot is already stopping on its own (a limit reached, the shared engine gone, Chrome closed), the first one only prints "Already stopping." and that stop keeps its own exit code. In every case the second one forces the stop | 130 |
| SIGTERM | 143 |

On an orderly stop (every stop above except exit code 2, which happens before anything starts) the bot first stops its own engine (freeing its memory), then records the game in progress, if any, as `stopped: <reason>`, closes the Chrome it launched (unless `--keep-browser`) and then deletes the profile's AI model folder, logs the disk use and releases its locks. The model folder is deleted whenever this bot launched Chrome (`chromeLaunched`), also when that Chrome had already exited (its window closed, or it crashed); not with `--keep-browser`, which leaves Chrome running, and not when the bot used a browser that was already open on its debugging port. The log is closed last: an event that comes after that (Chrome's exit, say) is still printed if it is one of the printed kinds, but not written to `events.jsonl`. A forced stop (the bot's second Ctrl+C or `stop`, arriving while a stop is under way) stops the engine, kills the Chrome it launched (unless `--keep-browser`), releases the locks and exits at once with code 130. It does not delete the model folder, and the game's row is written only if the orderly stop had already got that far.

## Site adapters (sites.mjs)

Each adapter is a plain object:

| Field | Meaning |
|---|---|
| `key` | The `--site` value; also the `site` column of `games.csv`. |
| `name` | Used in messages. |
| `url` | The page opened at start and when the bot navigates back. |
| `hostRe`, `paths` | The game's host name pattern and its page paths. Keys are only pressed while the page reports a path from `paths`. `hostRe` also picks the site's tab and tells a reload (still on the game) from a navigation back. |
| `init` | The page script (below). |
| `keepGoing` | Controls tried in order on the win screen. |
| `playAgain` | Controls tried in order after game over, when more games are wanted. |
| `newGameReloads` | `true` if the site reloads the page when a new game starts. The bot then waits up to 15 s for the reload and the adapter to attach again (`no-reload` is logged if none came). |
| `needsVisible` | Optional. `true` if the adapter can only attach in a visible window. Before a recovery reload or a new game the bot waits, checking every 2 s, until the window is shown again (not with `--headless`); a planned reload (`--reload-mb`) is put off instead. Moves carry on while it is minimised. |
| `modalSel` | CSS selector for dialogs that block moves, or `null`. Visible matches are counted at health checks and trigger `closeModal` during recovery. |
| `closeModal` | Controls that close such a dialog. |
| `consentPresent`, `consentReject` | Page expressions: is a cookie or privacy dialog showing, and decline it. `consentReject` may return a promise; a truthy result is logged as `consent-rejected`, and an error (in the page or in Chrome) as `consent-error`, which does not stop the bot. It runs once before play starts; both run at any health check where `consentPresent` is true, and before the bot presses a "keep going" or "new game" control (`clearConsent()`, which then waits 0.5 s). Use `'false'` for both if the site has none. |

### The page script (`init`)

`init` is a string of JavaScript that Chrome runs at the start of every document load, before the site's own scripts (`Page.addScriptToEvaluateOnNewDocument`). Write it as `(() => {${prelude(host, paths)} ... })();`, with `prelude` from `sites.mjs` (not exported; adapters live in that file) and `host` the host pattern as a regular expression literal in a string, as the current adapters do. The prelude uses `return`, hence the function wrapper: it returns at once inside iframes, and on any other host or path it reports `wrong-page` (for http and https pages) and returns.

It reports through two bindings the bot adds to the page:

- `__botState(JSON.stringify({ st, sc, mc, id, b, p }))` on every change of the game:
  - `st`: `fresh`, `playing`, `gameWon` (the win screen is waiting for "keep going") or `gameOver`. The bot moves only in `fresh` and `playing`; any other value stops it.
  - `sc`: score. `mc`: move count of the game; it must rise by exactly 1 per move.
  - `id`: the game's id. It must stay the same across reloads of the same game and change for a new game. A new id makes the bot close the old game's record and start a new one.
  - `b`: 16 ranks, row-major, row 0 at the top; 0 for empty, r for tile 2^r.
  - `p`: `location.pathname`.
- `__botEvent(JSON.stringify({ type, data }))`:
  - `attached` once the game can be read (`data`: a short label for the log). Keys are only sent after this, and again only after the next `attached` following any main-frame navigation.
  - `attach-failed` with the reason when the game cannot be read or is not standard 2048. The bot stops.
  - `wrong-page` (sent by the prelude).

The bot logs each event as `page-<type>`. The script may set `window.__bot` with the handlers that `js` controls call. Those handlers must refuse (return `false`) when the action is not allowed, as `reset()` and `restart()` do unless the game is over.

### Controls

A control is tried with a time limit for the game state to change: 800 ms for keep going, 3 s for a new game, at least 1.5 s for a `js` control. If the state does not change, `control-missed` is logged and the next control is tried. The list is abandoned if the screen it is for has gone.

| `how` | Fields | What happens |
|---|---|---|
| `focus-enter` | `sel`, optional `text`, `label` | Finds a visible element (one with client rects) matching the CSS selector `sel` whose text matches `text` (a regular expression literal written as a string, for example `'/Keep Going/i'`), focuses it, retrying for up to 2 s until the focus stays, then sends a real Enter key press. |
| `click` | `sel`, optional `text`, `label` | Finds the element the same way, for up to 2 s, and calls its own `click()`. No screen coordinates. |
| `js` | `js`, `label` | Evaluates the expression in the page. `false`, `null` or an exception counts as refused. Meant only as a fallback that calls the handler the button itself runs. Give it a `label`: the default label is built from `text` or `sel`. |

The label of the control that worked is logged in the `keep-going` and `play-again` events; for keep going it is also written to the `keep_going` column. A button that did not work shows up before it as `control-missed`. A control that fails with an error (in the page or in Chrome, the Enter key of `focus-enter` included) is logged as `control-error` and counts as missed.

### The current adapters

- **play2048.co (`play2048`) and play2048.co/classic (`classic`)** run the same game code. The script imports the page's own module script and finds the Svelte game store by its methods (`subscribe`, `move`, `sanitize`, `continueAfterWin`), then subscribes to it. The store's `move` is never called. Controls: focus "Keep Going" or "Play Again" and press Enter; fallbacks `continueAfterWin()` and `reset()` (game over only). Dialogs: `[aria-modal="true"]`, closed with their Cancel, Close, No or Continue buttons. Consent: the reject button (`.cmpboxbtnno`) inside the `#cmpwrapper` banner's shadow root. The main page also offers earned power-ups and an Undo at game over; the bot uses neither. The "Keep Going" and "Play Again" buttons stay hidden until their animation starts, so `focus-enter` keeps trying for up to 2 s until the focus stays. In the long games of 19 December "Keep Going" and "Play Again" went through the fallbacks; in the test runs since, with this retry, the buttons worked every time.
- **2048game.com (`2048game`)** is the original open-source 2048. The page builds its `GameManager` inside a `requestAnimationFrame` callback and keeps no global reference to it, so the script wraps `requestAnimationFrame` until `GameManager` exists, then wraps its `setup`, `actuate` and `keepPlaying` methods to report after they run. It refuses to attach unless `addRandomTile` still uses the standard 90% 2 / 10% 4 rule and `randomAvailableCell`, and the game is 4x4 with two start tiles. The site has no move counter or game id: the move count is worked out from the board and score (each move adds one tile; the score shows how many were 4s), and the id is kept in `localStorage` under `bot2048:game` with a signature of the board, so it survives reloads. The id's random part comes from `crypto.getRandomValues`, never the game's `Math.random`. Controls: click "Keep playing" or "Try again"; fallbacks call the game's own `keepPlaying()` and `restart()` (game over only). `restart()` reloads the page (`newGameReloads`). Because `requestAnimationFrame` does not run in a minimised window, `needsVisible` is set. Consent: the site shows an InMobi dialog ("We value your privacy", `#qc-cmp2-container`). While it is open the site's own buttons ignore clicks (keys still work); the 19 December games ran before the bot declined it, and their "Keep playing" went through the fallback. `consentReject` now declines it as a visitor would: it clicks a visible REJECT ALL (or DISAGREE, I DO NOT ACCEPT) button if there is one, otherwise MORE OPTIONS and then, within 3 s, REJECT ALL. The choice is saved in the bot's profile, so the dialog normally appears once per profile.

### Adding a site

1. Check that the game is standard 2048: 4x4, the usual merge rules, arrow keys, and after every move one new tile, a 2 (90%) or a 4 (10%), in a random empty cell. The engine assumes that rule, and the bot's move check treats anything else as a desync.
2. Find a read-only way to the board, score and state, without touching the game's random numbers or move functions. If the site has no move counter, derive it as the 2048game.com adapter does.
3. Write the adapter object in `sites.mjs`, starting `init` with `prelude(...)`, and add it to `SITES`. Its key becomes the `--site` value.
4. The launcher's menu and `HELP` in `main.mjs` list the sites by hand; add it there if it should be offered. `--both` always pairs play2048.co with 2048game.com.
5. Try it with a short headless run with `--engine-args "-T"` (see "Running from source"), then read `events.jsonl`: `page-attached`, `game-start`, no `desync`, and a `game-end` row. The win screen (`keep-going`) and the next game (`play-again`) only show up in games that get that far, so run those paths before relying on them.

## Files it writes

All under the runs folder (`RUNS` in `paths.mjs`: `bot/runs/` from source, `runs\` next to the exe):

| Path | Contents |
|---|---|
| `games.csv` | One row per game, appended when the game ends or the bot stops. Header written when the file is created. |
| `<date-time>/` | One folder per bot run (UTC time; `-2`, `-3` and so on if two bots start in the same second). |
| `<date-time>/events.jsonl` | Every event of the run, one JSON object per line. |
| `<date-time>/game-<id>.moves` | The bot's moves in that game, one letter each (`u`, `d`, `l`, `r`), written every 500 moves and at the end. |
| `<date-time>/game-<id>-end.jpg` | Screenshot of the final board when a game ends (not when the bot is stopped). Only the newest 30 across all run folders are kept. |
| `<date-time>/games-pending.csv` | A game's row, if `games.csv` could not be written (for example while it is open in Excel). |
| `bot.lock` | The engine lock, held by a bot that starts its own engine, by `sim.mjs` (unless `--attach`) and by `engine/test-engine.mjs --replay` (which takes the source and the exe lock). |
| `cdp-<port>.lock` | One bot per Chrome debugging port. |
| `sim-results.jsonl` | One line per game replayed by `sim.mjs`. |

`events.jsonl` and the console output contain absolute local paths (the `start` and `disk` events, for example). The runs folders are git-ignored; keep them out of commits and bug reports, or strip the paths first.

### games.csv columns

| Column | Meaning |
|---|---|
| `date` | When the row was written (ISO time, UTC). |
| `site` | Adapter key. |
| `game_id` | The adapter's game id. |
| `result` | `game over`, `replaced by another game`, or `stopped: <reason>`. |
| `score`, `top_tile`, `moves` | From the game's last state; `moves` is the page's move count, including moves made before the bot took over a game in progress. |
| `bot_moves` | Moves this bot made in the game during this run. |
| `minutes`, `moves_per_s` | Time from when the bot took up the game, and `bot_moves` per second over it. |
| `depth`, `engine_commit` | The `--depth` value, and the engine source commit (`fee3359` for the native engine; read from the checkout for WSL). |
| `engine_ms_p50`, `engine_ms_p95`, `engine_ms_max` | The engine's reply time per move, in ms. |
| `moves_over_1s` | Engine replies that took over 1 s. |
| `dropped_keys` | Key presses the page did not register within 1 s. |
| `recoveries` | Recoveries during the game. |
| `keep_going` | Label of the control that cleared the win screen, if any. |
| `engine_peak_ram_mb` | Highest engine memory seen at the once-a-minute checks (0 if never read). |
| `final_board` | The final board as the engine's 16-character string. |

A field that contains a comma, a double quote or a line break is written in double quotes, with any double quote inside doubled (the usual CSV rule, which Excel reads). That happens in `result` when a stop reason has a comma, for example "the engine says game over at move N, but moves are possible".

### Main event types in events.jsonl

Each line has `t` (seconds since the bot started), `type` and the event's fields. Problems are also printed to the console as JSON (cut to 400 characters), except `fatal`, which is printed as a readable `Stopped: <message>` line; normal progress is printed as plain sentences.

| Group | Types |
|---|---|
| Run | `start` (options, Node version, browser and engine paths), `disk`, `shutdown`, `fatal`, `stopped-while-busy`, `shared-engine-gone` (the engine shared with `--attach-engine` has stopped, or with `--both` the launcher reports that the first bot has exited, so this bot stops with exit code 0) |
| Engine | `engine-spawn`, `engine-self-test`, `warmup`, `engine-ready`, `engine-slow`, `engine-attach-wait`, `engine-stderr`, `engine-exit`, `engine-unexpected-reply` |
| Browser and page | `chrome-launched`, `chrome-attach`, `chrome-exit`, `page-attached`, `page-attach-failed`, `page-wrong-page`, `route-changed`, `js-dialog`, `renderer-crashed`, `consent-rejected`, `consent-error`, `waiting-visible`, `visible-again` |
| Game | `game-start`, `tile` (first 2048 and each larger tile), `win`, `keep-going`, `new-game`, `play-again`, `no-reload`, `game-end` (the `games.csv` row), `progress` |
| Checks and recovery | `desync`, `recover`, `recovered`, `key-skipped`, `control-missed`, `control-error`, `health`, `health-warning` (page heap over 300 MB or unknown, or over 30,000 DOM nodes), `planned-reload`, `reloaded`, `no-reload-hidden`, `disk-warning`, `background-download`, `csv-write-failed`, `screenshot-failed`, `finish-error` |

### Chrome profiles

`chrome-profile/` (and `chrome-profile-2048game/` for the second bot of `--both`) in the base folder. They hold the sites' saved games, so a later run resumes a game in progress. Chrome's cache is capped at 32 MB. Chrome's requests for its on-device AI models (about 46 MB per profile) are sent nowhere, and the model folder (`optimization_guide_model_store`) is deleted before the bot launches Chrome and again when the bot stops (see "What a run does" and the orderly stop above). If the folder shows up anyway, the 30-minute disk check logs `background-download`.

### Disk budget

The bot measures the whole base folder, plus the profile and runs folders if they are outside it. Over 950 MB it will not start. While playing it measures again every 30 minutes (after a key press, so not during the warm-up): over 800 MB it logs one `disk-warning` (printed to the console as JSON too), over 950 MB it stops (exit code 0). Over budget at start is exit code 1. From source the base folder is the whole project folder, so `dist/` (with the exe's own Chrome profiles and logs), `node_modules/` and `build/` all count. Two bots side by side each measure the same folder.

## Source and exe paths (paths.mjs)

`paths.mjs` tells the two apart with `node:sea`'s `isSea()`. It is the only module in `bot/` that reads `import.meta.url`, and only from source: the exe runs a CommonJS bundle of `main.mjs` and its imports (built by `tools/build-exe.mjs`), where `import.meta` is empty. Other modules take the source folder from `SRC_DIR` in `paths.mjs` (`sim.mjs` does). Keep it that way in any module that `main.mjs` imports.

| | From source (`node bot/...`) | As `2048-bot.exe` |
|---|---|---|
| Base folder (`BASE`) | the project folder (parent of `bot/`) | the folder holding the exe |
| Runs folder (`RUNS`) | `bot/runs/` | `runs\` next to the exe |
| Chrome profiles | `chrome-profile/`, `chrome-profile-2048game/` in the project folder | the same names next to the exe |
| Engine (`findEngineExe`) | `--engine PATH`; else `dist/2048-engine.exe`; else `engine/build/2048-engine.exe` | `--engine PATH`; else next to the exe; else `dist\` and `engine\build\` under the exe folder's parent |
| Another bot (`selfCommand`, used by the menu and `--both`) | `node bot/main.mjs <args>` | `2048-bot.exe <args>` |
| Disk budget measures | the project folder | the exe's folder |

So a bot run from source and the exe keep separate logs, profiles and lock files (`bot.lock`, `cdp-<port>.lock`). They still cannot run two native engines at once: on Windows, `Engine.start()` refuses while another `2048-engine.exe` is running. The Chrome port lock does not reach across them, though: a bot run from source that shares the exe's engine (`--attach-engine`) needs its own `--cdp`, or it attaches to the exe's Chrome.

## Tests

- `npm test` runs `node bot/test-rules.mjs`, then `node engine/test-move-table.mjs`. No engine program, no browser, a few seconds.
  - `bot/test-rules.mjs`: hand-worked cases, written out by hand from the rules of 2048 (12 lines, and one board moved in each of the four directions); `slide()` against a second, separately written copy of the textbook rule (drop the gaps, merge equal neighbours once from the leading edge, pad with empty cells) on all 104,976 lines of ranks 0-17; `afterstate()` against that copy applied cell by cell on 200,000 random boards in all four directions. The second copy is the same rule written again, so it catches slips in either copy, not a wrong rule; the hand-worked cases and `engine/test-move-table.mjs` check the rule itself. It also checks the four self-test boards, `glibcRand()` against `rand()` outputs from glibc itself, and `spawnedRank()` and the score identity on hand-made cases.
  - `engine/test-move-table.mjs`: `slide()` and `afterstate()` on the same lines and boards against a JavaScript port of the engine's `Board::BuildMoveMap` (`engine/upstream/board.cc`). The port is derived from the engine's code, so it lives in `engine/` and is under GPL-3.0 like the rest of that folder; keep code from the engine out of `bot/`.
- `npm run test:sites` (`node bot/test-sites.mjs [games]`): downloads 2048game.com's current game scripts (with the User-Agent `2048-bot-site-test/1.0`, which says what it is) into a temporary folder (deleted at the end; nothing of the site is kept in the repository), runs them after the adapter's `init` in Node's `vm` with a small fake DOM, plays random games (default 60) with the arrow key codes the bot sends, and checks every reported state, the game id across reloads and new games, both controls and their fallbacks, the share of 4s, and that the adapter refuses altered copies of the scripts. It needs the internet and does not check layout, ads, the consent dialog or anything else that needs a real browser. Exit code 2 means it could not run (for example the download failed). play2048.co has no such test.
- `node bot/sim.mjs [--depth 3] [--seeds 2001-2003] [--engine native|wsl|PATH] [--attach PORT]`: replays published games (seeds 2001-3000 at depths 3 and 8, from `engine/upstream/outputs/`) through the engine with glibc `rand()` spawns, as the engine's batch mode does, and compares move count and score. Unless `--attach` is given, it takes `bot.lock`, starts its own engine on port 20481 and stops it at the end. `--engine wsl` uses the WSL build and reads the published games from its checkout. `--help` lists the options. Never attach it to a live bot's engine: its `/reset` would clear that engine's cache and the two would interleave moves.
- `node engine/test-engine.mjs`: the engine's own tests (smoke test, `--watchdog`, `--replay SEED --depth N`). See its header. The smoke and watchdog tests start the full engine program (no `-T`) but send only boards of 2s and 4s, so the engine never builds its big tables; they take no lock (only `--replay` takes the bot's lock files) and do not check for a running engine, and while they run, a bot cannot start its own engine (`Engine.start()` refuses while any `2048-engine.exe` runs).

### What has been run (19 December 2026)

- `npm test` passes.
- The Windows engine through `engine/test-engine.mjs --replay 2001` reproduced the author's published games move for move. Depth 3: 21,588 moves, score 616,152, a 32768 tile, final board identical, 9.8 minutes. Depth 8: 14,880 moves, score 387,208, a 16384 tile, final board identical, 16.6 minutes; after the table build it ran at 31.1 moves per second with a median of 5.1 ms per move. Peak memory in both was 26.3 GB working set and 27.1 GB committed (1 GB = 1,024 MB, as Windows counts them), freed 1.1 s after the engine's stdin was closed. The smoke test passed 12 of 12 checks.
- A live run in visible Chrome at depth 8, with the engine built for Linux and run in WSL (the Windows engine plays the same moves, as the replays show): on play2048.co a game ended at 387,152 with a 16384 tile after 14,866 moves in 18.7 minutes. On 2048game.com the bot reached 16384 at move 7,509 and 32768 at move 14,974, and was at 565,488 after 19,567 moves (23.5 minutes) when it was stopped, still playing. A second play2048.co game was stopped at 80,552 (4096 tile). The raw rows are in the local `games.csv` files, which are not part of the repository.
- `sim.mjs` with the WSL engine matched the published depth-8 game for seed 2001 (14,880 moves, 387,208). Since it was switched to the native engine by default, only `node --check`, `--help` and its argument errors have been run; a full native replay through `sim.mjs` has not.
- The exe: `--help`, `--version`, error paths, short headless runs with `-T` on both sites, `--both` stopped cleanly, closing Chrome stops the bot and the engine, killing the launcher stops its children, the Edge fallback on 2048game.com, and `build.cmd` from a clean copy. Not yet tested: closing a visible window of the exe, and a real double-clicked console session.
- Short headless runs from source with `--engine-args "-T"`, each after the change for its site (logs in the local `bot/runs/`): on play2048.co (`--depth 1 --reload-mb 10`) seven new games through the "Play Again" button and five "Keep Going" presses, all with the page's own buttons, and five planned reloads that each brought back the same game; on 2048game.com the consent dialog declined (`consent-rejected`: "clicked REJECT ALL") and three games with "Keep playing" and "Try again" through the page's own buttons. In a 2048game.com run just before the consent change, four planned reloads brought back the same game while the buttons still fell back to `keepPlaying()` and `restart()`.
- A 15-minute headless run of two bots, the second sharing the first one's `-T` engine: both played until the first bot's `--max-minutes 15`; the second then stopped with exit code 1 on the lost engine connection, as the code did then. That run was before the shared-engine changes in `engine.mjs` and `bridge.mjs`, so it logged "engine socket error: read ECONNRESET".

After the review fixes of the evening of 19 December, from source:

- `npm test` passes (`bot/test-rules.mjs` and `engine/test-move-table.mjs`), and so does `npm run test:sites` with the test's own User-Agent, `2048-bot-site-test/1.0` (60 games).
- The engine smoke test passed 12 of 12 checks in 4.8 s; the engine's peak working set was 438 MB (it never built its big tables).
- Three headless runs of a play2048.co bot and a 2048game.com bot sharing its `-T` engine, with `--max-minutes` (two of 3 minutes, one of 1 minute through `--both`): each time the play2048.co bot stopped at its time limit, the 2048game.com bot logged `shared-engine-gone` and a `shutdown` with code 0, and the two stops ended at about the same moment. Exit codes were recorded for the 1-minute `--both` run only: the launcher exited with 0. These three runs came before the latest changes to the stop handling (the launcher's `engine-gone`, "Already stopping.") and to the argument and outside-move checks.

With the code as committed (all headless, with the `-T` engine and `--depth 1`):

- `npm test` and `npm run test:sites` pass.
- A key pressed from a second DevTools client while the bot played (at `--pace 1` in the pause before its key, and at the default pace while its own key was in flight) stopped the bot each time with "move N was not made by the bot", exit code 1, on both sites; it never played on. About 3 minutes on each site at the default pace, with planned reloads, Keep Going and Play Again through the pages' own buttons, gave no such stop.
- The launcher's `engine-gone` reached a sharing bot while it played, while idle at start-up and while waiting for the engine: each stopped with exit code 0. `stop` once (orderly, 130), twice (forced, 130, its Chrome gone), during start-up (no "Playing:" line) and while already stopping at a time limit ("Already stopping.", exit code 0) behaved as described above, as did a second Ctrl+C within 1 s with `--both`, a `stop` after the menu's answers, a repeated `--port` with `--both`, and the launcher's option errors (exit code 2).
- Timed `--both` runs ended with exit code 0 for the launcher and both bots, from source and with the rebuilt `2048-bot.exe` (2 minutes: games, Keep Going and a planned reload on each site, the consent dialog declined, no desync).
- `tools/build-exe.mjs` built from the project folder, from `C:\` and from another user folder with no local folder name in either program (an independent byte scan agreed). It refused planted folder names in every spelling it looks for (also with PowerShell unavailable, for the 8.3 form), left the output folder unchanged when it refused or when a program there was locked, and refused bad arguments with exit code 2.

## Known limits

- The adapters depend on each site's current code. play2048.co's current build says its /plus page is available until 31 December 2026, so a new build is likely in January 2027. If the bot then reports "game store not found" (play2048.co) or "GameManager is not the expected one" (2048game.com), the adapter needs updating.
- 2048game.com needs a shown window for a new game or a page refresh; while minimised it plays on and waits at those points.
- The engine reads tiles up to 65536; the bot stops at 131072.
- The 2048game.com consent dialog is found by its container (`#qc-cmp2-container`) and its button texts. If those change and the bot cannot decline it, the site's buttons ignore clicks while it is open and "Keep playing" and "Try again" go through the logged fallbacks.
- Keep one game tab per bot profile: tabs share one saved game.
- Do not press keys or click in a game the bot is playing: it would see a move it did not make and stop. Closing a cookie banner is fine.
- If a lock error names a process that is not the bot, delete the lock file it names (process ids can be reused).
- A bot started by hand with `--attach-engine` (not through `--both`) learns that the shared engine has gone only from its next engine request. One that makes none, for example one waiting for its minimised 2048game.com window to be restored, waits on (`--max-minutes` still applies) and stops with exit code 0 once it asks the engine again. Through `--both` the launcher tells the second bot as soon as the first exits (`engine-gone`), so it stops then, with exit code 0.
