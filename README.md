# 2048 bot

A bot for Windows that plays 2048 in a real Chrome window. It comes as two programs, `2048-bot.exe` and `2048-engine.exe`. Every move is chosen by a native engine: Hanhong Xue's [2048-ai](https://github.com/macroxue/2048-ai) (the `2048b` program, an expectimax search with large endgame lookup tables), patched and ported to Windows in `engine/`. The bot, written in Node.js, drives Chrome over the DevTools protocol, presses real arrow keys, and reads the game's state through a small adapter script that it injects into the page. It plays on [play2048.co](https://play2048.co/), [play2048.co/classic](https://play2048.co/classic) and [2048game.com](https://2048game.com/).

## Results so far

These results come from the runs of 19 December 2026, with the bot run from source and the engine built for Linux and run in WSL, not from the two Windows programs. Two games ran side by side in visible Chrome windows, sharing one engine at search depth 8 (the default):

| Site | How it ended | Score | Top tile | Moves | Playing time |
|---|---|---|---|---|---|
| play2048.co | game over | 387,152 | 16384 | 14,866 | 18.7 min |
| 2048game.com | stopped by us, still playing | 565,488 | 32768 | 19,567 | 23.5 min |

On 2048game.com the 16384 tile came at move 7,509 and the 32768 tile at move 14,974. The play2048.co bot then started a second game, which we stopped at 80,552 points (4096 tile, 3,749 moves). Playing time starts after the warm-up of about 10 minutes.

Caveats:

- Three games, one of them finished, are not a statistic. For a larger sample: the engine's author reports 1,000 games at depth 8 that reached 16384 in 98.7% of games, 32768 in 80.5% and 65536 in 3.5%, with an average score of 711,769 (the author's own figures, in `engine/upstream/README.md`).
- The Windows engine (`2048-engine.exe`) was checked separately, by replaying the author's published games through it: `engine/test-engine.mjs --replay` plays the published games for seed 2001 (one at depth 3, one at depth 8) through it, move by move, and both came out exactly as published: the same number of moves, score, top tile and final board. At depth 3: 21,588 moves, 616,152 points, a 32768 tile, 9.8 min. At depth 8: 14,880 moves, 387,208 points, a 16384 tile, 16.6 min, and after the one-time table build 31.1 moves per second with a median of 5.1 ms per move. Peak memory was 26.3 GB working set and 27.1 GB committed (GB as Windows counts them, 1,024 MB each).
- On 2048game.com a key press twice went unregistered. Each time the bot reloaded the page, the same game came back, and play went on.

## Requirements

- Windows 10 or 11, 64-bit. Tested on Windows 11 only.
- Google Chrome. Without Chrome the bot uses Microsoft Edge (tried on 2048game.com); `--chrome PATH` picks another Chromium browser.
- 32 GB of RAM or more. The engine builds about 27 GB of lookup tables in memory during a warm-up of about 10 minutes at the start of every session. The tables are never saved to disk. The bot does not check free memory before it starts, so close other large programs first.
- Internet, only for the game page. The bot and the engine talk over 127.0.0.1.
- Disk: about 90 MB for the two programs, about 100 MB for each Chrome profile, plus logs. The bot counts everything in its folder: it will not start if the folder holds more than 950 MB, and it stops by itself if the folder grows past that (it checks every 30 minutes while it plays, and logs a warning at 800 MB). So give the programs a folder of their own, not Downloads or the desktop.
- CPU: the engine's search uses one core, at below-normal priority.

## Quick start

1. Get `2048-bot.exe` and `2048-engine.exe`: download `2048-bot-1.0.0-windows-x64.zip` from the [Releases page](https://github.com/SadmanSal1m/2048-bot/releases) and unzip it (everything is in a folder `2048-bot-1.0.0` inside the zip), or build them (see [Build from source](#build-from-source)). Keep the two programs together in a folder of their own; the bot writes its logs and Chrome profiles next to them, and counts that whole folder against its disk budget. A build also writes `README.txt` (short instructions) and a `licenses` folder (the license texts) next to the programs; if you pass the programs on, include those too.
2. Double-click `2048-bot.exe`. The programs are not signed, so the first time Windows may say "Windows protected your PC": click More info, then Run anyway. If Smart App Control is on, Windows may block unsigned programs with no way to allow them, and then the bot cannot run. A console window asks three questions:
   - which game: 1) play2048.co, 2) play2048.co/classic (no power-ups), 3) 2048game.com, 4) play2048.co and 2048game.com side by side (Enter picks 1);
   - how many games (Enter: until you stop it);
   - whether to show the Chrome window (Enter: yes).
3. The bot starts the engine and opens Chrome on the game page. The engine then warms up for about 10 minutes while the board stays still, the console says "Engine ready", and the bot starts to play. A progress line follows every 30 seconds.
4. To stop, press Ctrl+C in the console, or close the bot's Chrome window. Either way the game in progress is recorded and the engine stops, which frees its memory. If a stop hangs, press Ctrl+C again to force it: the engine stops and the Chrome window the bot opened is closed at once, and the game in progress may then go unrecorded. If the bot is already stopping by itself when you press Ctrl+C (at its time limit, say), it says "Already stopping." and finishes that stop; a second Ctrl+C forces it. With option 4 the play2048.co bot owns the engine: closing its window stops both bots (the 2048game.com bot then says that the shared engine has stopped, and stops too), while closing the 2048game.com window stops only that one.

Results and logs go next to the programs:

- `runs\games.csv`: one row per game with the site, result, score, top tile, moves, minutes, moves per second, engine timings and memory, recoveries and the final board. If the file is locked (open in Excel, say), the row goes to `games-pending.csv` in that run's folder.
- `runs\<date-time>\` (UTC): `events.jsonl` with every event, `game-<id>.moves` with one letter per move, and `game-<id>-end.jpg` with the final board (the newest 30 screenshots are kept).
- `chrome-profile\`, and `chrome-profile-2048game\` for the 2048game.com bot of option 4: the bot's own browser profiles. The sites save the game there; if the page shows a game in progress when the bot starts, the bot carries on with it.
- `runs\bot.lock` and `runs\cdp-<port>.lock`, while a bot runs: they stop a second bot from starting a second engine or taking over the same Chrome. A lock left by a bot that is no longer running is taken over at the next start.

Run from source, the bot writes its logs to `bot\runs\` and its profiles to the repository folder.

## Command-line options

`.\2048-bot.exe --help`, in a terminal opened in the programs' folder, lists them all. PowerShell, the usual terminal in Windows 11, needs the `.\` in front of the name, and cmd accepts it. With options the menu is skipped, and the bot plays one game on play2048.co/classic unless `--site` and `--games` say otherwise.

The bot refuses an option name it does not know, a missing value, a number it cannot use and a word that is neither an option nor an option's value (such as `-games 3`, with one dash), at once and with exit code 2, so a misspelt `--max-minute` cannot quietly drop the time limit. `--depth` and `--games` take whole numbers; `--port`, `--cdp` and `--attach-engine` take whole numbers from 1 to 65535. With `--both` (and menu option 4) the launcher reads the options first and refuses the same kinds of mistake (an unknown option, a stray word, a missing value) with the bot's messages and exit code 2, before anything starts. It checks the two ports it uses itself, `--port` and `--cdp2`, the same way (exit code 2), and leaves the other numbers to the bots, which check them as they start. Options given with `--menu` are checked before its questions, and `--menu` with `--both` is refused (menu choice 4 is `--both`).

| Option | Default | What it does |
|---|---|---|
| `--site play2048\|classic\|2048game` | `classic` | The game page: play2048.co, play2048.co/classic, 2048game.com. |
| `--both` | | play2048.co and 2048game.com side by side, sharing one engine (menu option 4). The two windows split the main screen. `--cdp`, `--profile` and `--port` apply to the play2048.co bot, `--cdp2` and `--profile2` (9362, `chrome-profile-2048game`) to the 2048game.com bot; `--site`, `--window` and `--attach-engine` are ignored. |
| `--games N` | 1 | Games to play; 0 plays until you stop it. |
| `--max-minutes N` | no limit | Stop after N minutes, counted from the start (warm-up included). The limit is checked between moves, and also while the bot waits for a minimised 2048game.com window to be restored. The warm-up always finishes first. |
| `--headless` | | No browser window. Stop it with Ctrl+C. |
| `--depth N` | 8 | Engine search depth. Lower is weaker and faster per move; the warm-up takes about as long. |
| `--pace N` | 60 | At most N moves per second (200 at most). |
| `--window x,y,width,height` | `40,40,1400,1000` | Where the browser window goes. |
| `--front` | off | Bring the browser window to the front when it opens. Off, so it does not take focus from what you are doing. |
| `--keep-browser` | off | Leave the browser open at the end. Not with `--headless`. |
| `--no-warmup` | | Skip the warm-up; the first game then pauses at one move while the engine builds its tables. |
| `--engine PATH\|native\|wsl` | `native` | The engine. `native` is `2048-engine.exe` next to the bot (from source: in `dist\`, then `engine\build\`). `wsl` is an older setup, described under [Limitations](#limitations). |
| `--engine-args "..."` | | Extra engine flags, for tests. `-T` runs a small engine without the big lookup tables, for short test runs. |
| `--port N` | 20480 | The engine's port on 127.0.0.1. |
| `--attach-engine PORT` | | Use an engine another bot started, and never stop it. Give this bot `--no-warmup` and its own `--cdp` and `--profile`. When that engine stops (its bot has stopped), this bot says so and stops too, as an ordinary end (exit code 0). |
| `--chrome PATH` | Chrome, then Edge | The browser. |
| `--cdp N`, `--profile DIR` | 9361, `chrome-profile` | The browser's debugging port and profile folder. One bot per port: a second bot on a port that a running bot uses is refused. |
| `--reload-mb N` | 400 | Reload the game page when its JavaScript heap passes N MB (10 at least; checked once a minute). The reload comes between two moves while the game is in play, and the bot stops unless the same game comes back, with the same move count, score and board. If the page is not back within 30 seconds, the bot loads it again and still compares the game that comes back with the one before the reload. On 2048game.com a minimised window is reloaded only once it is shown again. |
| `--menu` | | Show the menu; the other options given are added for the bot. |

From source, `node bot/main.mjs` (or `bot\play.cmd`, which runs it) takes the same options and shows the same menu. `node bot/bridge.mjs` runs a single bot with the same options, without the menu, `--both` or `--help`; its messages about an unknown option or a stray word point to `node bot/main.mjs --help`. Running from source needs Node.js 24 and a built engine, and no npm packages.

## How it works

- **Engine server.** The bot starts `2048-engine.exe -S 20480 -d 8 -W` at below-normal priority. The engine listens on 127.0.0.1 only. It answers `GET /move?board=<16 characters>` with `u`, `l`, `r` or `d` (`g` when no move is left) and `GET /reset` with `ok`, one request at a time. The bot keeps one connection open and resets the engine's search cache before each game. With `-W` the engine exits when its standard input closes; the bot holds that pipe, so whenever the bot ends, a crash or a forced kill included, the engine ends too and frees its memory. Only one engine runs on a PC at a time. Before any key is pressed, a self-test sends four boards that each allow exactly one move, which catches a mirrored board. Then the warm-up plays an offline practice game of up to 1,000 moves, so the engine builds its tables before the real game starts.
- **DevTools bridge** (`bot/bridge.mjs`). The bot starts Chrome with its own profile and a remote-debugging port, with sync, background networking and component updates turned off, and a 32 MB cache. Chrome would still fetch about 46 MB of on-device AI models into each profile, so the bot sends those requests nowhere and deletes the profile's model folder before it starts Chrome and again when it stops, also when Chrome was closed first (not with `--keep-browser`, which leaves Chrome running). Over the DevTools protocol it injects the site adapter into every page load, receives the game state through two bindings, and presses keys with `Input.dispatchKeyEvent`. It uses Node's built-in WebSocket and fetch.
- **Site adapters** (`bot/sites.mjs`). Both play2048.co pages are a Svelte app: the adapter imports the page's own module script and subscribes to its game store, which it finds by the store's methods. 2048game.com runs the original open-source 2048: the adapter waits for its `GameManager` and wraps three methods (`setup`, `actuate`, `keepPlaying`) to report after each one runs; the original methods run unchanged. It attaches only to a 4x4 game with two start tiles whose new tiles still follow the standard rule (a 2 nine times in ten, otherwise a 4). That site has no move counter, so the adapter works the count out from the board and the score. An adapter reports only the 16 tiles, the score, the move count, the game state, a game id and the page path.
- **Consent dialogs.** Before play starts, at the once-a-minute check, and before it presses one of the site's buttons, the bot declines the site's cookie or privacy dialog if one is showing: on play2048.co with the banner's reject button, on 2048game.com (an InMobi dialog) with MORE OPTIONS, then REJECT ALL. On 2048game.com this matters: while that dialog is open, the site ignores clicks on its own buttons (arrow keys still work). The choice is saved in the bot's Chrome profile.
- **Checks on every move** (`bot/rules.mjs`). The engine's move must be legal. After the key press, the page's move count must change within 1 second; if it does not, the bot recovers (below). The new board must be the predicted board plus exactly one new 2 or 4 in an empty cell, one move later in the same game, and the score must match the tiles (each tile's merge value, minus 4 for every 4 that appeared). On any mismatch in the board or the score the bot stops. If the page's move count changes in the same game while the engine is choosing a move, or in the short pause just before the bot's key press, someone else made that move (a key pressed in the bot's window), and the bot stops with a message that says so. The same goes for a move count that goes up by 2 or more with the bot's key (a key from outside landed at the same moment).
- **Recovery.** If the adapter is not attached (after a new page load or a crashed tab), the page leaves the game, or a key is not registered within 1 second, the bot closes a dialog that blocks the game (on play2048.co, with the dialog's own Cancel, Close, No or Continue button), takes keyboard focus back from an ad frame, or reloads the game page (or goes back to it) and waits up to 30 seconds for the adapter. It then checks the board and score again before the next move. More than 20 recoveries or 20 unregistered keys in one game stop it. When the page's JavaScript heap passes 400 MB (`--reload-mb`; 2048game.com's page grows with its ads), the bot reloads it between two moves, and stops unless exactly the same game comes back: the same game id, move count, score and board.

## Fair play

The bot keeps these rules (see `bot/bridge.mjs` and `bot/sites.mjs`):

- Moves are real arrow-key presses only. The bot never calls the game's move functions, and it never reads or influences the game's random numbers, which decide the new tiles: the adapters never call `Math.random`.
- Standard 2048 only. It never presses Undo or the play2048.co power-ups, and never presses N, R, Escape or digit keys. The only keys it sends are the four arrows, and Enter on a button it has focused.
- It never clicks by screen position, so it cannot hit an ad. "Keep going" after 2048 and "new game" (only after a game is over) use the page's own buttons. Only if a button does not respond does the bot call the handler that the button runs, as a fallback that it logs; the new-game handler refuses unless the game is over. The `keep_going` column of `games.csv` records which way was used. In the long games of 19 December (see [Results so far](#results-so-far)) the fallback did the work on both sites. That was before two fixes: the bot now waits until play2048.co's button can take keyboard focus, and it declines 2048game.com's privacy dialog, which made that site ignore clicks on its buttons. In short headless test runs after these fixes, the page's own buttons worked every time on both sites. The bot also declines the sites' cookie and privacy dialogs, and closes dialogs that block the game, with their own buttons.
- It checks every move against the 2048 rules and stops on any mismatch instead of playing on blind.
- It stops at a 131072 tile, because the engine cannot read boards past 65536.

This is for personal experimenting. Do not pass off bot scores as your own or submit them to leaderboards. The bot loads each site's pages and ads like a visitor, so long unattended runs create automated traffic on ad-funded sites; check each site's terms and do not run it where automated play is not allowed.

## Build from source

You need:

- Windows;
- Node.js 24, from https://nodejs.org;
- TDM-GCC 10.3, 64-bit, from https://jmeubank.github.io/tdm-gcc/, installed at its default location, `C:\TDM-GCC-64`. With the compiler somewhere else, give its `g++.exe` to `node engine/build.mjs --cxx PATH` (or set the `CXX` variable to it before `build.cmd`).

Open a console window (Command Prompt or PowerShell) in the project folder and run:

```
.\build.cmd
```

Written this way, the command works in both. Do not start `build.cmd` by double-clicking it: its window closes as soon as the build ends, and any error message goes with it.

It runs three steps:

1. `node engine\build.mjs` builds `dist\2048-engine.exe`.
2. `npm ci` installs the two build tools, esbuild and postject, if `node_modules` is missing. This needs the internet once.
3. `node tools\build-exe.mjs` builds `2048-bot.exe` in `build\exe\` and checks that no local folder names ended up inside it or `2048-engine.exe` (see [Releases](#releases)). Only then does it copy `2048-bot.exe` to `dist\` (and `engine\build\2048-engine.exe` too, in the rare case that it is newer than `dist\`'s) and write `dist\README.txt` and `dist\licenses\` (the license texts, listed under [Releases](#releases)). If the check fails, it writes nothing to `dist\`.

The steps can also run separately (`npm run build` runs the first and the third):

```
node engine/build.mjs [--out DIR] [--cxx PATH]
npm ci
node tools/build-exe.mjs [--out DIR]
```

`tools/build-exe.mjs` accepts only `--out DIR` (or `--out=DIR`) and `--help` (or `-h`); anything else, `--out` without a folder (nothing after it, or a word that starts with `-`) or `--out build\exe` (under any spelling of that folder) exits with code 2 before any work, so a mistyped option never builds into `dist\` by mistake. The build also stops at once, with exit code 1, if a license text it ships is missing from the project (`LICENSE`, `engine\upstream\LICENSE`, `engine\NOTICE.md`, `tools\licenses\node-LICENSE.txt` and `node-version.txt`, or the files in `tools\licenses\tdm-gcc\`).

- **Engine.** `engine/patch-engine.mjs` copies the upstream sources from `engine/upstream` to `engine/build/src` and applies the changes listed in `engine/NOTICE.md`, each marked `bot2048 <id>` in the code. An edit that does not match the upstream text exactly stops the build. `build.mjs` uses `C:\TDM-GCC-64\bin\g++.exe` when it exists, otherwise `g++` on PATH; `--cxx PATH` or the `CXX` variable picks another compiler, which must use GCC's posix thread model. The result is a static exe of about 1 MB that needs only DLLs every Windows has. There is no `-march` flag, so it runs on any x86-64 PC.
- **Bot.** `tools/build-exe.mjs` bundles `bot/main.mjs` into one file with esbuild, turns it into a Node single-executable-application blob, and injects that into a copy of the `node.exe` that runs the build, after removing node.exe's Microsoft signature. The blob's configuration names its files relative to `build\exe`, where the blob is made, because Node stores the path as given and an absolute one would put your folder names inside the program. For the same reason esbuild runs with the project folder as its working folder (`absWorkingDir`): the bundle names each module in a comment, and those names are then relative to the project, wherever the build was started from. All of this happens in `build\exe\`; the program is copied to `dist\` (or the `--out` folder) only after the check described under [Releases](#releases), and then deleted from `build\exe\`. The result is unsigned, about 90 MB, and carries the Node version you build with. Close `2048-bot.exe` before you rebuild it. The Node.js license text it copies, `tools/licenses/node-LICENSE.txt`, is the one for the Node version in `tools/licenses/node-version.txt` (v24.22.0); the build warns when you build with another version, and that file should then be replaced with that version's `LICENSE`.
- **Linux engine.** On Linux, `node engine/build.mjs` builds `dist/2048-engine` with g++ and the upstream makefile's flags. The Windows port is entirely inside `#ifdef _WIN32`, so Linux compiles the upstream code plus the other patches. Built in WSL Ubuntu, it compiles and passes the engine's smoke and watchdog tests. The bot itself was written for and tested on Windows.

### Releases

Build a release into a folder of its own, named after the version:

```
node tools/build-exe.mjs --out build\2048-bot-1.0.0
```

Start from an empty folder (delete an earlier one of the same name first): the build replaces its own files there but leaves anything else. The engine comes from `dist\` (or from `engine\build\`, whichever is newer), so build the engine first; without one, the build ends with a note that there is no `2048-engine.exe` yet. The folder then holds exactly what goes into a release zip, and nothing else (`build\` is not part of the repository):

- `2048-bot.exe` and `2048-engine.exe`;
- `README.txt`, the short instructions the build writes;
- `licenses\`, with:
  - `bot-LICENSE.txt`: this project's MIT License;
  - `node-LICENSE.txt`: the license of the Node.js runtime inside `2048-bot.exe`;
  - `engine-GPL-3.0.txt` and `engine-NOTICE.md`: the engine's license, and its origin and every change made to it (`engine/NOTICE.md`);
  - `engine-runtime-MinGW-w64-runtime.txt`, `engine-runtime-winpthreads.txt`, `engine-runtime-default-manifest.txt` and `engine-runtime-RUNTIME-gcc-tdm.txt` (the GCC Runtime Library Exception): the notices of the runtime code and the default manifest that TDM-GCC links into `2048-engine.exe`, copied from `tools/licenses/tdm-gcc/`.

Then zip the folder itself, so that everything in the zip sits in that one folder. However the zip is unpacked, even with an "Extract here" that puts the zip's contents where the zip is, the programs then land in a folder of their own, not loose in Downloads, where the bot would count the whole Downloads folder against its disk budget. Windows' own `tar` writes zip files with forward slashes in the names, which every unzip tool reads:

```
tar.exe -a -cf build\2048-bot-1.0.0-windows-x64.zip -C build 2048-bot-1.0.0
```

Release 1.0.0 was made this way and published on GitHub with the tag `v1.0.0`; the release notes give the zip's SHA-256.

Never zip the whole `dist\` folder. Once the bot has run from there, it also holds `runs\` (your logs, which contain local paths) and the `chrome-profile*\` folders (the bot's Chrome profiles, with your saved games).

The build also checks the programs themselves, before it writes anything to its output folder (`dist\`, or the `--out` folder). `tools/build-exe.mjs` stops with "Not fit to share" (naming each program and what was found in it) and exit code 1 if a local folder name appears inside the new `2048-bot.exe` or inside the `2048-engine.exe` that will ship (the newest of `engine\build\`'s and `dist\`'s if it is newer than the output folder's own, otherwise the output folder's own). It looks for the project folder, your home folder (whose name is usually your Windows user name), the 8.3 short forms of those two (such as `C:\Users\ABCDEF~1`, which Windows gives some programs; the build gets them from Windows PowerShell and from the spelling of the TEMP folder, and its "checked" line says so if PowerShell could not be asked), and, when the project is inside the folder that holds the users' home folders (normally `C:\Users`), the project's path below that folder (for example `<name>\Documents\2048-bot`). Each is looked for as UTF-8 and as UTF-16 text, with either slash, with backslashes doubled (as in JSON) or not, with forward slashes and spaces as `%20` (as in `file:///` addresses), and in any letter case (A to Z only; other letters, such as accented ones, are compared as they are). In UTF-16 that case folding works byte by byte, so it also pairs a few characters outside ASCII, such as `Ł` with `š`; that can only add matches. A match counts only where the name ends: at the end of the file, or before a character other than a letter, digit, space, `.`, `_`, `-` or any character outside ASCII (such as `é`, or `€`). So a short folder name such as `C:\a` does not match the start of a longer name. The project's path below the users' folder, which has no drive in front, must also start where a name starts (not after a letter from A to Z, in either case, or a digit). A bare drive root such as `C:\` is not looked for. When the check fails, the new `2048-bot.exe` is deleted from `build\exe\`, and the output folder is left as it was ("Nothing was written to ..."). Before it replaces `2048-bot.exe` or `2048-engine.exe` there, the build also checks that each can be written: one that is running (locked) stops the build with "Cannot write ... Is 2048-bot.exe or its engine still running?" and exit code 1, before anything in the folder has changed. Any other failure in that step (a full disk, say) stops it with "Cannot write <file> (<reason>)" and exit code 1, but may leave the folder partly written. In both cases the new `2048-bot.exe` is deleted from `build\exe\`; build again once the cause is gone. A bare home-folder name (your user name, without the path) is not looked for in the programs, since as a word it can be part of node.exe itself (user, owner, test); the build only warns if it is in the bundle (`build\exe\2048-bot.cjs`), the part of `2048-bot.exe` made on your PC.

`README.txt` ends with a "Source and licenses" section: the engine's origin (2048-ai by Hanhong Xue, commit `fee3359`), the date it was changed (19 December 2026), its license (GPL-3.0, with no warranty) and where the source is, then the licenses of the bot, of the Node.js runtime and of the runtime code inside `2048-engine.exe`. The source line comes from `repository` in `package.json` (a string, or an object with a `url`), with the tag `v<version>` (for example `v1.0.0`). A GitHub repository can be given in any of npm's forms: `OWNER/REPO`, `github:OWNER/REPO`, `git@github.com:OWNER/REPO`, or a github.com address that starts with `https://`, `http://`, `ssh://` or `git://` (with or without `git+` in front), each with or without a final `.git` or `/`; each becomes `https://github.com/OWNER/REPO`. A `#...` part is dropped first. Any other `https://` address (also with `git+` in front) that does not contain `github.com` (in any letter case) is used as it is, without the `git+`, a final `/` and then a final `.git`. Anything else stops the build with exit code 1 before it bundles anything: among them a github.com address with more than `OWNER/REPO` in it (such as `.../tree/main`), an `http://` address that is not GitHub's, and npm's other shortcuts such as `gitlab:OWNER/REPO`. Here `repository` is `git+https://github.com/SadmanSal1m/2048-bot.git`, which becomes `https://github.com/SadmanSal1m/2048-bot`, so `README.txt` says the source is at `https://github.com/SadmanSal1m/2048-bot/tree/v1.0.0`. Without `repository`, the build prints a note that `README.txt` cannot say where the source code is, and `README.txt` says only that the source is in the repository the programs came from. Before you publish a release, check that `repository` names the repository you publish from (a fork should set its own), and publish the matching source under that tag: `2048-engine.exe` is under GPL-3.0, so its source must be available to those who get it.

## Tests

```
npm test                                         rules model and engine move table, a few seconds
npm run test:sites                               2048game.com adapter
node engine/test-engine.mjs                      engine smoke test, about 5 s
node engine/test-engine.mjs --watchdog           engine exits when its parent is killed
node engine/test-engine.mjs --replay 2001 --depth 3      (or --depth 8)
```

- `npm test` runs two files, and needs neither the engine program nor a browser:
  - `bot/test-rules.mjs` checks the bot's rules model (`bot/rules.mjs`) first against hand-worked cases, written out by hand from the rules of 2048 (12 lines of four cells, and one board moved in each of the four directions). Then it compares it with a second, separately written copy of the textbook rule (drop the gaps, merge equal neighbours once from the edge the tiles move toward, pad with empty cells) on every line of tiles up to 131072 (104,976 lines) and on 200,000 random boards in all four directions. That copy is the same rule written again, so it catches slips in either copy but not a wrong rule; the hand-worked cases and `engine/test-move-table.mjs` check the rule itself. It also checks the four self-test boards, `glibcRand()` against `rand()` values from glibc itself, new-tile detection and the score identity.
  - `engine/test-move-table.mjs` checks the same rules model, on the same lines and boards, against the engine's own move table: a JavaScript port of `Board::BuildMoveMap` from the engine's `board.cc`. It lives in `engine/` because that port comes from the engine's GPL-3.0 code.
- `npm run test:sites` (`bot/test-sites.mjs`) is an offline check of the 2048game.com adapter against the site's current scripts. It downloads those scripts, so it needs the internet, but it opens no browser.
- `engine/test-engine.mjs` tests `dist\2048-engine.exe` (`--exe PATH` for another) on port 20490 (`--port`). The smoke test makes 12 checks: the four one-move boards, `/reset`, a game-over board on a second connection, no answer on the PC's network address, a second engine on the same port refused, the first engine still serving after that, exit when stdin closes, no process left behind and no table files written. `--watchdog` kills the engine's parent process and checks that the engine exits by itself within 5 seconds. Both start the full engine program (without `-T`), but every board they send holds only 2s and 4s, so the engine never builds its big lookup tables: in one smoke run on Windows its peak working set was 438 MB. `--replay SEED --depth 3|8` runs the smoke test, then plays the author's published game for that seed through the server, placing new tiles with `glibcRand()` (the same numbers as glibc's `rand()`) as the author's batch run did, and compares moves, score, top tile and final board with `engine/upstream/outputs`. A replay needs about 28 GB of RAM: it refuses to start with less than 30 GB free (`--min-free-gb` changes that), takes the same lock files as the bot so the two never run together, takes 10 to 17 minutes, and appends its result to `engine/build/test-results.jsonl`.
- `bot/sim.mjs` is the earlier offline replay tester: it plays a range of the author's published games (`--seeds 2001-2003`) through a full engine (native by default, or `--engine wsl`) and compares the number of moves and the score. It needs the same RAM as the bot and writes to `bot/runs/sim-results.jsonl`; `--help` lists its options. It matched the published depth 8 game for seed 2001 with the WSL engine; it has not yet run a full game with the native engine.

Checked with the packaged programs so far: `--help`, `--version` and the error messages; short headless runs on play2048.co and 2048game.com with the engine's `-T` option; `--both` started and stopped cleanly; when Chrome closes, the bot and the engine stop; killing the launcher stops the bots it started; the Edge fallback on 2048game.com; `build.cmd` from a clean copy of the repository. Not yet tried with the .exe: stopping it by closing one of its visible windows, and a real double-click session at the console.

Checked from source in headless Chrome with the engine's `-T` option, each after the fix for its site: on play2048.co the page's Keep Going and Play Again buttons worked every time, and five planned page reloads (`--reload-mb 10`) each brought back the same game; on 2048game.com the privacy dialog was declined, and the page's Keep playing and Try again buttons worked every time. Four planned reloads on 2048game.com also brought back the same game, in a run just before the consent fix.

## Repository layout

| Folder | Contents |
|---|---|
| `bot/` | The bot: launcher and menu (`main.mjs`), Chrome bridge (`bridge.mjs`), site adapters (`sites.mjs`), engine client (`engine.mjs`), 2048 rules model (`rules.mjs`), file locations (`paths.mjs`), and tests. |
| `engine/` | The engine: the upstream 2048-ai files, unchanged (`upstream/`), the patcher, build and test scripts, and `NOTICE.md` (origin, license and every change). The scripts write the patched sources and test results to `engine/build/`. |
| `tools/` | `build-exe.mjs`, which packages the bot as `2048-bot.exe`, and `licenses/`, license texts that the build copies to `licenses\` next to the programs (`dist\licenses\`, or in the `--out` folder): the Node.js license, and in `tdm-gcc/` the notices of the TDM-GCC runtime code inside `2048-engine.exe`. |
| `research/` | `RESEARCH.md`, the research and decision log written while the bot was designed and built. Parts of it, such as the WSL setup, describe an earlier design. |

At the top level are `build.cmd`, `package.json`, `package-lock.json` and `LICENSE`. `dist/` and `build/` are build output and are ignored by git, as are `node_modules/` and the Chrome profiles and `bot/runs/` that a run from source makes.

## Limitations

- The engine needs about 27 GB of RAM and a warm-up of about 10 minutes in every session, because its tables are never saved. Only one engine runs on a PC at a time; two bots can share it (option 4), and then they take turns, because it answers one request at a time.
- The adapters depend on how each site is built. If a site changes, the bot is likely to stop with a message such as "the site may have changed" rather than play blind, and its adapter in `bot/sites.mjs` needs updating.
- While the bot plays in a visible window, do not press keys or click in its game. A key pressed there is a move the bot did not make: it stops, and says that a move was not made by the bot or (for a key that landed at about the same moment as the bot's own) that the page's board is not the predicted one. Both messages ask whether keys were pressed in its game window. Keep one game tab per bot profile.
- On 2048game.com a new game or a page refresh needs a shown window. The bot plays on while the window is minimised and waits at those points until you restore it; `--max-minutes` still applies while it waits.
- The bot stops at a 131072 tile (see Fair play).
- The 950 MB disk budget counts the whole folder the bot runs from: as the .exe, its own folder; from source, the whole repository folder, `.git\`, `dist\` and `node_modules\` included.
- On 2048game.com the bot finds the privacy dialog's buttons by their text (MORE OPTIONS, REJECT ALL). If the dialog changes so that the bot cannot decline it, the site's buttons do not respond while it is open, and the bot falls back to their handlers, which it logs.
- The programs are not signed.
- `2048-bot.exe` is built on Node.js and keeps `node.exe`'s version information, so Windows shows it as "Node.js JavaScript Runtime" (in Task Manager's Processes tab and in the file's Properties; the Details tab shows `2048-bot.exe`). It is not published by the Node.js project.
- `--engine wsl` expects an engine at `~/bot2048/2048-ai/2048b` inside a WSL distribution named Ubuntu. That is how the 19 December games ran, but this repository does not create that setup.
- Tested on one PC (Windows 11, 64 GB of RAM), and so far with three live games; see [Results so far](#results-so-far) and [Tests](#tests).

## Credits and licenses

- The engine is [2048-ai](https://github.com/macroxue/2048-ai) by Hanhong Xue, at commit `fee3359`, under the GNU General Public License, version 3. `engine/upstream/` holds the upstream files unchanged, with their `LICENSE`; `engine/patch-engine.mjs` makes the changes, and `engine/NOTICE.md` lists them. The `engine/` folder and the `2048-engine.exe` built from it are under GPL-3.0: `2048-engine.exe` is a modified version of 2048-ai, so if you pass it on, pass on or offer its source under the same license.
- Everything else (the bot, its tools and documents, but not the third-party license texts in `tools/licenses/`) is under the MIT License; see [LICENSE](LICENSE). The bot is a separate program: it starts the engine and asks it for moves over a local HTTP connection, and contains no engine code.
- `2048-bot.exe` is built on the Node.js runtime, which has its own license (MIT, plus the licenses of the libraries Node.js includes).
- `2048-engine.exe` is linked statically by TDM-GCC, so it also contains runtime code from MinGW-w64 (its runtime and winpthreads) and from GCC (under the GCC Runtime Library Exception), and a default application manifest. Their notices are in `tools/licenses/tdm-gcc/`.
- The build copies the license texts next to the programs, in `licenses\`: `bot-LICENSE.txt`, `node-LICENSE.txt`, `engine-GPL-3.0.txt`, `engine-NOTICE.md` and the four `engine-runtime-*.txt` notices (see [Releases](#releases)).
- This project is not affiliated with or endorsed by the operators of the sites or the makers of the software named here.
