> **About this file.** This is the research and decision log written in December 2026 while designing and building the bot. It is kept as written, except that personal details and folder paths on the author's PC were removed, the PC's hardware and software inventory was cut down to a short summary (a 6-core desktop with 64 GB of RAM and an 8 GB GPU), the details of how play2048.co stores its saved game were removed, and references to the research working files now say that those files are not included in this repository. Parts of it describe earlier designs that the Windows build has since replaced, for example the engine running only inside WSL2 Ubuntu and saving its lookup tables to disk, a Chrome window started by hand, play on play2048.co/classic only, and a planned `C:\bot` folder: the bot now starts Chrome itself, uses the native `2048-engine.exe` by default, has the engine build its tables in RAM at every start and never save them, and also plays play2048.co's main page (never using its power-ups) and 2048game.com. The plan to replace the GPL-3.0 engine with an MIT one (M4) before sharing the bot was also dropped: the engine is shared under GPL-3.0, with its complete source in `engine/` (see `engine/NOTICE.md`). [README.md](../README.md) describes the current state.

# 2048 Bot: Research Report and Build Plan

*Final edition, 19 December 2026. This is the chief judge's synthesis of three swarm designs, corrected with five follow-up research passes (G1-G5), the critic's review and the verified research bundle. Target machine: a 6-core desktop with 64 GB of RAM and an 8 GB GPU, running Windows 11 with WSL2.*

*Revised after the swarm, 19 Dec: your goal is a **five-digit tile** (16384, 32768 or 65536), with no upper limit, not a five-digit score. Sections 0, 1 and 10 now measure the plan against that goal.*

**Evidence tags.** Every key number carries one of these:

| Tag | Status | Meaning |
|---|---|---|
| **[C]** | confirmed | A verifier re-read the primary source, read the code, or re-ran the test. "src" means read from source code, not executed. |
| **[M]** | confirmed (measured) | Measured on this PC by the swarm, 18 Dec 2026. |
| **[X]** | corrected | An earlier draft had it wrong. The value shown is the corrected one. |
| **[U]** | unverified | An estimate, a model result or an assumption. The plan treats each one as a check item. |
| **S** (suffix, e.g. [C,S]) | self-reported | Reported by the project's own author, never independently replicated. |

Bracketed IDs point into the research: `[search:N4]` style IDs are the verified research bundle, `[G1:N12]`, `[G2-8]`, `[G3:N4]`, `[G4:N12]`, `[G5-7]` are the five gap-research passes. Appendix A lists every claim the plan depends on.

**Terms used throughout:**
- **Expectimax:** a game-tree search that alternates "pick the best move" layers with "average over every possible tile spawn" layers.
- **Ply / depth:** how many move layers are searched. Two conventions exist; do not mix them. Guei, Jaśkowski and TDL2048 count "k-ply" as k move layers. macroxue's `-d N` means N+1 move layers [search:N28, C].
- **Lookup table / endgame table (tablebase):** a precomputed table of the best move or the success probability for a family of late-game positions. The bot looks the answer up instead of searching.
- **n-tuple network:** a learned position evaluator made of large lookup tables, each indexed by the tiles in a fixed group of 6 cells.
- **TD (temporal-difference) learning:** the self-play method used to train n-tuple networks.
- **Tile-downgrading:** when a 32768-or-larger tile is on the board and some smaller value is missing, the bot halves the big tiles, searches that smaller-looking board, and plays the chosen move on the real board [ntuple-td:N5, X].
- **Transposition table (TT) / cache:** a table of positions already evaluated during search.
- **Page cache:** Linux keeps recently read file contents in RAM; several processes reading the same file share one copy.
- **Copy-on-write (COW):** a process that modifies a shared memory page gets its own private copy of that page.
- **CDP (Chrome DevTools Protocol):** Chrome's remote-control interface. It can inject scripts into a page and send real ("trusted") keyboard and mouse input.
- **WSL2:** the Linux virtual machine built into Windows.
- **SPRT:** sequential probability ratio test, an A/B test that stops as soon as the evidence is strong enough.

---

## 0. The verdict

1. **What to build:** macroxue/2048-ai's `2048b` engine (expectimax search plus about 18 GB of saved near-optimal lookup tables) running in WSL2 Ubuntu as a localhost "board in, move out" server, driven by a dependency-free Node 24 script (about 400 lines) that controls a visible Chrome on https://play2048.co/classic over CDP.
2. **Expected results:** macroxue's published 1,000 games at depth 8 [search:N4, C,S]: **711,769 average; 8192 (and so 2048) in 99.7%, 16384 in 98.7%, 32768 in 80.5%, 65536 in 3.5%.** **For your goal, a five-digit tile, that means 16384 in 98.7% of games, 32768 in about four games out of five, and 65536 (the frontier) in 3.5%.** As scores: six digits in 98.7-99.7% of games, seven digits in at most about 3.5%. Milestone M2 reproduces these numbers on this PC before we call them ours.
3. **Speed:** estimated 20-40 moves/s on this PC at depth 8 [U], so a typical 25,000-move game takes about 10-21 minutes.
4. **What the RAM does:** the first run computes the tables in memory (README: 27 GB free needed); afterwards the ~18 GB of saved tables sit in the Linux page cache, shared by every engine process, and each process adds about 0.45 GB [G1:N14, C src]. The same engine's older 5 GB tables scored 647,347 and 72.1% at 32768 (2019 code, so part of the gap is code changes) [C,S].
5. **What the GPU does:** nothing during play, honestly. Every published GPU approach (neural networks, MuZero) plays weaker, and the strongest engines are CPU-only [search:N23, C]. Its one honest job is an optional, gated n-tuple trainer for a challenger engine (M5). Expected score gain from the GPU: about zero.
6. **How it plays in the browser:** an injected script subscribes to the game's own state store and passes on only the 16 tile values, the score, the move count and the game state. The bridge presses trusted arrow keys and, on every move, checks that the engine's move is legal, that the new board is exactly the predicted board plus one spawned tile, and that the score matches the board. It never uses undo, power-ups or the page's random seed. This bridge design is already proven on this PC with a stand-in engine: one full live game of 14,947 moves, 387,460 points, 0 dropped moves, 0 integrity errors [G3:N1, M].
7. **First milestone (M1):** 1-2 days of work, one `sudo apt install g++ make` in Ubuntu (needs your Ubuntu password), and a 30-60 minute first table build. Exit: three clean live games at `-d 3` that each pass the 2048 "You Win" dialog, plus one handled game over and restart, with zero integrity mismatches. M1 beats 2048, but at `-d 3` it reaches 16384 in only 81.4% of games (published). Your goal, a five-digit tile in about 99% of games, needs depth 8: restart the same server with `-d 8`, then prove it over 200+ games in M2.
8. **The ceiling upgrade is out of reach for now:** game-difficulty/2048EndgameTablebase (EGTB) reports 772-785k average, 86-88% at 32768 and 8.4-8.9% at 65536 [C,S], but its author states the table set needs "10TB+ space and 128GB+ RAM" [G5-2, C], and the builds would take an estimated 7-9 weeks of this CPU [G5-27, U]. This PC has 64 GB of RAM and nowhere near 10 TB of free disk [M].

---

## 1. What the target means

**Scoring rules** (original game and play2048.co) [records-scores:N1, N23, browser:N5, C]:
- Each merge adds the new tile's value to the score.
- After each move that changes the board, one tile spawns in a uniformly random empty cell: a 2 with probability 0.9, or a 4 with probability 0.1. Games start with 2 tiles.

This gives an exact identity, which the bot uses as an integrity check on every move [records-scores:N2, C]:

> **Score = Σ over board tiles of v·(log2 v − 1) − 4·N4**, where N4 is the number of 4-spawns so far.

The identity held on every one of 14,947 live moves on play2048.co [G3:N1, M]. Each move adds 2.2 to the board's tile sum on average, so first reaching tile 2^n takes about 2^n / 2.2 moves [records-scores:N6, C].

| Top tile | Score when first made | Final score if it stays the top tile | Moves to first reach | 5 moves/s | 10 moves/s | 20 moves/s | 40 moves/s |
|---|---|---|---|---|---|---|---|
| 1024 | ~9.0k | 9.0k-16.0k | ~465 | 1.6 min | 0.8 min | 0.4 min | 0.2 min |
| 2048 | ~20.1k | 20.1k-36.1k | ~930 | 3.1 min | 1.6 min | 0.8 min | 0.4 min |
| 4096 | ~44.3k | 44.3k-80.4k | ~1,860 | 6.2 min | 3.1 min | 1.6 min | 0.8 min |
| 8192 | ~96.8k | 96.8k-177k | ~3,720 | 12.4 min | 6.2 min | 3.1 min | 1.6 min |
| 16384 | ~210k | 210k-387k | ~7,450 | 25 min | 12.4 min | 6.2 min | 3.1 min |
| 32768 | ~453k | 453k-840k | ~14,900 | 50 min | 25 min | 12.4 min | 6.2 min |
| 65536 | ~971k | 971k-1.81M | ~29,800 | 99 min | 50 min | 25 min | 12.4 min |
| 131072 (never reached by anyone) | ~2.07M | up to 3,932,100 | ~59,600 | 199 min | 99 min | 50 min | 25 min |

**How the table was built** [records-scores:N3, N4, N6, C]; arithmetic re-checked for this edition:
- Score when 2^n is first made ≈ (n − 1.18)·2^n. Example: 32768 → 13.82 × 32768 = 452,854.
- Final score with 2^n as the top tile ranges up to ≈ (n − 2.18)·2^(n+1). Example: 32768 → 12.82 × 65536 = 840,172.
- Moves to reach 2^n ≈ 2^n / 2.2. Example: 65536 → 29,789. Minutes = moves ÷ rate ÷ 60.

**Independent checks:**
- EGTB's "comparable score" column: 97k / 210k / 453k / 971k for 8192 / 16384 / 32768 / 65536 [search:N27, C].
- One logged game first reached 65536 at move 29,823 with a score of 971,264 [records-scores:N6, C].
- EGTB's 1,500-game report: median moves to the first 32768 = 14,915 and to the first 65536 = 29,813.5 [C,S].
- On this PC, the live play2048.co game made 1024 at move 488, 2048 at 957, 4096 at 1,890, 8192 at 3,755 and 16384 at 7,496 [G3:N2, M] (the formula predicts 465 / 930 / 1,860 / 3,720 / 7,450).

**Maximum score:** 3,932,100, not the widely quoted 3,932,156. The quoted figure counts one forced 4-spawn where there are really 15 [records-scores:N5, X].

**Whole games:**
- macroxue depth 8: mean 24,701 moves per game (17 moves/s × 1,453 s), median 27,827, 95th percentile 29,833, longest 52,093 [search:N4; G1:N22, C].
- macroxue depth 6: mean about 24,500 moves (196 × 125), median 26,122 [G1:N22, C].
- EGTB: median game 29,066 moves (help.md); 29,087 median and 27,569 mean in the parsed live data [G4:N18, C,S].
- At 10 / 20 / 40 moves/s, a 25,000-move game takes 42 / 21 / 10 minutes; the longest published depth-8 game (52,093 moves) would take 87 / 43 / 22 minutes.

**Your target, a five-digit tile, in context:**
- **The only five-digit tiles are 16384, 32768 and 65536.** The only larger tile possible on 4×4, 131072, needs a perfect 16-cell chain plus a 4-spawn at exactly the right moment, and nobody has ever reached it. So "no limits" on this board means: 16384 every game, 32768 as often as possible, and 65536 as the record to chase. A 10-digit score cannot happen on 4×4, because the ceiling is 3,932,100 points.
- **macroxue depth 8** (published, 1,000 games): 16384 in 98.7%, 32768 in 80.5%, 65536 in 3.5% [search:N4, C,S]. **EGTB full tables:** 99.9% / 86.1% / 8.4%, but out of reach on this PC (§4.3).
- **How long it takes:** first reaching 16384 takes about 7,450 moves. The live test on this PC made one at move 7,496, with a weaker engine than this plan uses [G3:N2, M].
- **For comparison:** the qpwoeirut solver (examined from a local copy) reaches 16384 in only 34.6% of games and never reaches 32768 [search:N16, X].
- **The same results as scores:** 16384 is worth about 210k points when first made, so a five-digit tile always means a six-digit score. P(score ≥ 100,000) lies between P(16384) and P(8192): **98.7-99.7%** for macroxue depth 8 [X; derived from search:N4]. **Seven digits** needs a 65536 tile: at most about 3.5% of games with macroxue, about 9% with EGTB's full tables.
- **"Beat 2048 every time" holds in practice, not as a guarantee.** The best proven bound for an explicit strategy is a win probability of at least 0.99969 [records-scores:N19, C]. Zero failures in 1,200 games would bound the failure rate at 0.25% or less (rule of three: 3/1,200).

---

## 2. State of the art

| Approach | Example | Average score | 16384 | 32768 | 65536 | Conditions | Source | Status |
|---|---|---|---|---|---|---|---|---|
| Heuristic expectimax + endgame tablebases | EGTB, full tables | 772,353 (1,200 games; median 819,808); 785,398 (1,500 games, pooled) | 99.9% | 86.1%; 87.67% (CI 85.9-89.2) | 8.4%; 8.93% (CI 7.6-10.5) | Adaptive depth 1-9, no undo, CPU only, 11 moves/s (June 2025 README), hardware not stated. Needs locally built free12-2k, free11-2k, 4442f-2k, free11-512 tables ("10TB+ space and 128GB+ RAM"). The 1,500-game pool mixes 4 AI variants | EGTB README, help.md, live report; [G5-2] | [C,S] |
| Same engine, standalone (no on-disk tables) | EGTB standalone | not stated | not stated | ~80% | not stated | Search plus three small distilled tables compiled into the program. The 80% claim states no game count, hardware or build [G4:N12]. The web build is single-threaded and weaker | EGTB README; [G4:N3] | [X,S] |
| Heuristic expectimax + near-optimal lookup tables | macroxue 2048b, d8 | 711,769 | 98.7% | 80.5% | 3.5% | 1,000 games, Xeon 2.3 GHz, 17 moves/s, tables need 27 GB RAM to build | macroxue README | [C,S] |
| Same | macroxue d6 | 690,621 | 97.5% | 78.0% | 3.3% | 1,000 games, 196 moves/s | same | [C,S] |
| Same | macroxue d4 | 625,898 | 92.9% | 70.7% | 3.2% | 1,000 games, 1,864 moves/s | same | [C,S] |
| Same | macroxue d3 | 493,058 | 81.4% | 52.5% | 1.3% | 1,000 games, 6,461 moves/s; 8192 in 93.7% | same | [C,S] |
| Same, small 5 GB tables (2019 code) | macroxue d8 | 647,347 | not stated | 72.1% | 2.8% | 1,000 games | same | [C,S] |
| n-tuple TD + expectimax | Guei 2-stage 8x6 OTD+TC, 6-ply with downgrading | 625,377 ± 40,936 | 98.8% | 72 ± 12% | 0 of 100 | Only 100 games; 2.5 moves/s on one thread | arXiv 2111.11090 | [C] |
| Same | Guei, 3-ply | 563,316 | not stated | 57.9% | ~0.02% | 10k games | arXiv 2212.11087 | [C] |
| Same | LoganBradley787 v2, depth 3 with downgrading (= Guei 4-ply) | 589,335 ± 12,170 | 97.6% | 62.5% | not stated | 1,000 games; MIT weights downloadable | Logan README | [C] |
| n-tuple + exact block tables | Logan v3 | 574,188 ± 2,986 | not stated | 57.8% | 1.5% | 20,000 games; 42 GB tables; depth 2 | Logan README | [X] |
| n-tuple, time-limited search | Jaśkowski, 1 s per move | 609,104 ± 38,433 | 97% | 70% | not stated | 100 games; weights now return 404 | arXiv 1604.05085 | [X] |
| Heuristic expectimax only | ziap, 2^21 budget (WASM) | 540,135 | 94.7% | 53.5% | 0.1% | 1,000 games; 26.5 moves/s per thread | ziap README | [C] |
| Same | nneonneo (through the browser) | median 387,222 | 94% | 36% | 0% | 100 games, depth up to 8 | StackOverflow answer | [X] |
| Same, **live on this PC through this plan's bridge** | nneonneo 2048.dll (TDM-GCC build) | 387,460 (1 game) | reached at move 7,496 | no | no | play2048.co/classic, visible Chrome 159, ads on, 15.1 moves/s overall; proves the bridge, not a strength estimate | G3 run | [M] |
| MCTS + n-tuple evaluation | Guei study | ~555k at 4,400 simulations; best 573,900 at 50k | not stated | not stated | not stated | 1,000 games per setting; no better than expectimax for the same node count | arXiv 2212.11087 | [C] |
| Neural network (GPU) | Stochastic MuZero | ~510k | not stated | not stated | not stated | About 8 V100-days per training run | ICLR 2022; 2212.11087 | [C] |
| Neural network | Gumbel + Stochastic MuZero | 394,645 | not stated | not stated | not stated | 100 test games | 2212.11087 | [C] |
| Neural network | CNN value network, 3-ply | 406,927 | not stated | 26.0% | not stated | 240 h of training on an RTX 2080 Ti | Matsuzaki 2021 | [C] |
| Deep RL | PPO, 50M environment steps | 4,286 | 0% | 0% | 0% | Never reached 2048 in 6,000 games | umqadir/rl-2048 (not peer reviewed) | [C] |
| Corner expectimax (examined from a local copy) | qpwoeirut | 201,641 | 34.6% | 0% | 0% | 500 games | local results-stage3.csv | [X] |

**What the table says:**
1. **CPU search plus tables wins.** Every result above 700k comes from CPU search on top of large tables held in RAM. None uses a GPU. All the top numbers are self-reported; none has been independently replicated (risk R1).
2. **Compare at equal depth.** Guei's 6-ply equals macroxue's d5 (660,650 average, 74.8% at 32768) [existing-code:V4, C]. At the same depth, n-tuple networks and macroxue's heuristic are close. The late-game tables separate them at 65536: 2.7-3.5% for macroxue against about 0.02% for pure n-tuple play.
3. **Extra thinking time pays little beyond about 100 ms per move or 5-6 ply.** Jaśkowski: 100 ms per move scored 589k, 1 s scored 609k [C]. macroxue: d6 to d8 adds 3.1% to the average [C].
4. **65536 is decided in the late game.** From a board holding 32768+16384, Logan's players go on to 65536 about 4% of the time [ntuple-td:V5, C]; EGTB converts about 11.5% (8.4% reach 65536 of the 72.8% that reach 32768+16384) [G5-28, C,S]. Better late-game tables are the lever for 7-digit scores, and they are also the part that needs terabytes.

---

## 3. Recommended architecture

```
 Windows 11 (native)                                          WSL2 Ubuntu (.wslconfig memory=36GB)
 +------------------------------------------------+          +---------------------------------------------+
 | Chrome 159, visible, own profile C:\bot\...    |          | ORACLE 127.0.0.1:8080 (GPL-3.0)              |
 |   https://play2048.co/classic  (one tab only)  |          |   ./2048b -S 8080 -d 8   (no -I)             |
 |   init script injected at document start:      |          |   expectimax, 9 move layers, p >= 2^-12      |
 |     game store.subscribe -> botState binding   |          |   Tuple10/Tuple11 tables, ~18 GB files,      |
 |     saved game in localStorage: not read       |          |   held in the Linux page cache               |
 |   <- trusted arrow keys (Input.dispatchKeyEvent)          |   P1 loopback bind (M1)                      |
 +-----------^-------------------|------------------+          |   P2-P5 per-connection cache, tuple mutex,   |
             | CDP ws://127.0.0.1:9222            v           |   per-request clear (M2)                     |
 +-----------+---------------------------------------------+  +----------------------^----------------------+
 | C:\bot\bridge.mjs  (Node 24, no npm packages)            |  raw TCP, one request    |
 |   sync on moveCount, one request in flight, pacing 60/s  |--in flight, 127.0.0.1 ---+
 |   legality + afterstate/one-spawn + score identity       |  GET /move?board=<16 ranks> -> u, d, l, r or g
 |   guarded clicks only, JSONL log of every (board, move)  |
 +----------------------------------------------------------+
 OFFLINE   12 independent `2048b` batch processes (tables shared through the page cache) + Node harness
 LATER     :8081 EGTB standalone proxy (M3a, optional)     :8082 own Rust n-tuple engine, MIT (M4, optional)
 OPTIONAL  GPU: CuPy n-tuple TD trainer, gated (M5) -> weights for :8082
```

**The core rule:** every engine sits behind one contract, board in and move out.
- The game state lives in the page, which saves it to localStorage on every move. A reload restored the exact board, score, move count, state and game id in 5 of 5 live tests, in 0.17-0.36 s [G3:N17, N18, M].
- An engine crash, an engine swap or a bridge restart therefore loses nothing.
- After the M2 server patches, the macroxue oracle also gives the same move for the same board every time (until then its answer can depend on cache history; see §4.1).
- EGTB or a future engine plugs in on another port without touching the bridge.

### Judge scores

| Design | Strength (0.30) | GPU/RAM value (0.20) | Feasibility (0.20) | Browser (0.15) | Evidence (0.15) | Weighted total |
|---|---|---|---|---|---|---|
| **pragmatic (winner)** | 7.5 | 5.5 | 9.0 | 9.0 | 8.0 | **7.70** |
| gpu-ram-first | 7.5 | 7.0 | 7.0 | 8.5 | 8.5 | 7.60 |
| max-strength | 8.0 | 6.5 | 5.0 | 8.0 | 8.5 | 7.18 |

(Weighted totals re-checked: 2.25 + 1.10 + 1.80 + 1.35 + 1.20 = 7.70; 2.25 + 1.40 + 1.40 + 1.275 + 1.275 = 7.60; 2.40 + 1.30 + 1.00 + 1.20 + 1.275 = 7.175.)

**Why pragmatic won:**
- **What all three agreed on:** CPU search plus RAM tables is what wins; the GPU adds about nothing to the score; the bridge should use CDP, subscribe to the game store and send trusted keys.
- **pragmatic** reaches the strongest engine with published 1,000-game results in 1-2 days, with the least new code. Its Node bridge is the path already shown to work on this PC, now including one full-length live game [browser:N9; G3:N1, M]. It also has the most robust failure handling.
- **gpu-ram-first** uses the same engine but writes its CDP client and harness in Rust, which is more work. Its GPU/RAM analysis is the best, so that analysis is grafted in.
- **max-strength** has the highest ceiling and the best statistics, but its target is out of reach on this hardware. The gap research made this starker: the EGTB SOTA table set needs 10 TB+ and 128 GB+ RAM per its author [G5-2], far beyond this PC's RAM and free disk [M]. Without that, the max-strength plan reduces to the same macroxue engine with far more build risk.

**Grafted into the winner** (details in the sections shown):
- From max-strength: the EGTB track (§4.3, §10), the SPRT and two-part 65536 statistics (§9), the engine-reproduction gate and determinism test (§4.1, §9), the afterstate-plus-one-spawn integrity check (§7), and the point that a GPU trainer only earns its keep while the CPU is busy (§6).
- From gpu-ram-first: the loopback-only server patch (§4.1, §8), the GPU role ledger (§6), simulator identity tests and the harness reproduction check (§9), per-arm sample sizes (§9), router variants (§4.4), the startup self-test and developing against a local clone (§7).
- From both: an overnight memory-stability test (§8).
- Judge's additions: measured the hardware and the WSL2 install; Logan weights kept in their native layout until the gate passes; one shared JavaScript rules model for the bridge and the offline harness.

**Post-judging corrections (they do not change the ranking; they change the plan's details):**
1. The macroxue server is not thread-safe and not deterministic as shipped. Benchmarks now use 12 independent batch processes, not 12 clients on one server, and the server gets small patches in M2 (§4.1) [critic; G2].
2. macroxue saves its tables only at a normal program exit and never in server mode, so the first run must be a batch run (§4.1, §8) [G1:N12, G2-12].
3. WSL Ubuntu has no compiler yet; one `sudo apt install` is needed [G1:N1, M].
4. The WSL memory cap drops from 40 GB to 36 GB: Windows and your apps were using about 21 GB [G1:N4, M].
5. The "Keep Going" win button is never focused, so a bare Enter fails; the bridge focuses the button first (§7) [G3:N4, N5, M].
6. M3a (EGTB without new disk) shrinks to a speed pilot: its standalone strength cannot be told apart from macroxue's at any practical sample size, and the "small tables" idea was dropped [G4:N6, N16].
7. M3b (EGTB full tables) needs 10 TB+, not 2-4 TB [G5-2, G5-7].
8. The GPU trainer setup switches to `cupy-cuda12x[ctk]` to avoid a CUDA version trap (§8) [critic; G5-19].

---

## 4. Engine and search spec

### 4.1 Production oracle: macroxue `2048b` (M1 onward)

| Setting | Live (default) | Benchmark | Smoke test |
|---|---|---|---|
| Binary | `2048b` (big tables, `-DBIG_TUPLES`) | same | same |
| Mode | server, `-S 8080` | batch, `-i <games> <seed>` | server |
| Flag | `-d 8` | `-d 6` (1,000 games) and `-d 8` (200 games) | `-d 3` |
| Move layers searched | 9 | 7 / 9 | 4 |
| Probability floor, min_prob = 2^-(N+4) | 2^-12 ≈ 2.4e-4 | 2^-10 ≈ 9.8e-4 | 2^-7 ≈ 7.8e-3 |
| Published speed (Xeon 2.3 GHz) [C] | 17 moves/s (58.8 ms/move mean) | 196 moves/s (5.1 ms/move) | 6,461 moves/s |
| Estimated speed here, one process [G1:N28, U] | 25-45 moves/s before bridge overhead | 300-500 moves/s | far above the 60/s display cap |
| Published result, 1,000 games [C,S] | 711,769 / 80.5% / 3.5% | 690,621 / 78.0% / 3.3% | 493,058 / 52.5% / 1.3% |

The last row gives average score / share reaching 32768 / share reaching 65536.

**How it works** [search:N5, C]:
- Leaves are scored with a row heuristic, a score map over 2^20 rows.
- Branches whose evaluation falls below a "pass score" are pruned.
- Before searching, the engine looks the position up in two near-optimal tables: Tuple11 (two rows and one column still move) and, if that gives probability ≤ 0.1, Tuple10 (only the bottom row and right column move).
- Tail latency: when the first search returns a negative score, the engine re-runs the whole search with the cache skipped and pruning off, which more than doubles the cost on bad positions [G1:N24, C src].

**Flags, and why `-I` is left off** [G2-11, C src]:
- `-d N` is honoured together with `-S`: getopt sets max_depth before RunServer starts. The default depth without `-d` is 7. `-d` also sets min_prob [critic; G1:N24, C src].
- The README's server example is `./2048 -S 8080 -I`. `-I` sets interactive mode, which swaps the evaluation for an orientation-symmetric heuristic, max(left, right) + max(up, down), so the engine can play a board built in any corner. The published numbers use the batch heuristic, which only rewards one orientation. We leave `-I` off to match the published strength.
- Consequence: the engine is tuned for its own corner. Let the bot start every game from a fresh board. Resuming the bot's own game after a crash is fine; attaching to a game a human started in another corner will be evaluated badly.

**Table lifecycle** [G1:N9-N13, N19, N26; G2-12, C src]:
- **Lazy build.** The tables are not built up front. Each missing entry is computed the first time play needs it, by exhaustive expectimax. The values are a deterministic calculation, so the filling order changes speed, never values.
- **Saved only at a normal exit, and never overwritten.** Saving happens in a destructor when the program exits normally, with the file opened as O_CREAT|O_EXCL. If the file already exists, nothing new is saved. So: Ctrl+C, an out-of-memory kill or `wsl --shutdown` during the first run loses all 20-25+ minutes of work; **server mode never exits normally and never saves**; and the first run's coverage is frozen for good.
- **Sparse chunks are dropped on save.** A 1 KiB chunk with fewer than 10% valid entries is not saved (flag `-s`, default 0.1) and is recomputed in every later process, which causes latency spikes in server mode. `-s 0` saves every chunk; the files then grow toward the in-memory size (up to about 27 GB). Because values are deterministic, `-s` changes speed only.
- **Sizes.** Tuple10 file (`tuple_moves.10a`): at most 3.96 GiB. Tuple11 big file (`tuple_moves.11b`): at most 40.55 GiB if every chunk were filled; the README's "18 GB of disk" is the expected saved size [C,S]. A 2022 screenshot of two servers shows 18.4-18.8 GB of mapped files, which fits [G1:N10, C].
- **Rules that follow:** the first run is a batch run that exits normally (§8 step 5); back up both files afterwards; to extend coverage, delete both files and run a longer first batch. `2048` and `2048b` share the name `tuple_moves.10a`, so build and run only `2048b` in its directory.
- **Monitoring:** each runtime table computation prints exactly one " \b" byte pair, so they can be counted from stdout; log any move over 1 s as a probable runtime computation.

**Threads, cache and thread safety** [G2-1 to G2-10, C src]:
- The server starts one detached thread per TCP connection. Each thread loops on `read()`, so one persistent connection carries many requests. It does one `read()` per request and closes the connection if the board is not in that read, so each request must be sent in a single write, with no pipelining [G2-27].
- The search itself is single-threaded and uses no random numbers and no clock [G2-4].
- **Shared cache:** `Node::cache` is one static, unlocked, direct-mapped table of 2^22 × 16 B = 64 MiB, shared by every thread. Batch mode clears it before each game; server mode never clears it [G2-2].
- **Not deterministic as shipped:** a cache hit only needs the same board and an entry computed at equal or greater depth and probability, so the move chosen depends on what the cache already holds [G2-3]. In a JavaScript model of the search, 12 games sharing one cache diverged from private-cache play in 11-12 of 12 games, and one client playing games back to back on a never-cleared cache diverged in 11 of 12 [G2-20, G2-22, U model]. The draft's claim "the same board always gets the same move" was false for the unpatched server [X].
- **Table race:** reading a table entry for the first time copies its chunk to the heap, and the code publishes the chunk pointer before filling it. A second thread can read uninitialised entries, 97.7% of which look valid. This is the only path to a wrong or illegal move, and it needs two requests running at once [G2-5, G2-6, C src; frequency U].
- **Rule from M1 on:** exactly one connection with one request in flight. Never open a second connection while a request is pending, because the old thread keeps searching.

**Server patches** (small C++ edits in `2048.cc` and `node.h`):

| # | Patch | When | Why |
|---|---|---|---|
| P1 | Bind `htonl(INADDR_LOOPBACK)` instead of `INADDR_ANY` | M1 | Keeps the engine off your network. Measured: a 127.0.0.1-bound server in WSL is reachable from Windows at 127.0.0.1 [G1:N5, M] |
| P2 | Per-connection cache: make `TryAllTiles` use a `thread_local Cache*` pointer; in `RunAgent` allocate the cache on the heap with `std::make_unique<Cache>()`; in batch mode point it at one heap cache. Do **not** declare a `thread_local Cache` object (64 MiB of static thread-local storage makes thread creation fail and aborts the server on its first connection [G2-8, U derived from glibc source]) and do not put one on the stack | M2 | Removes cache sharing between threads and between games |
| P3 | One global `std::mutex` held around the `tuple11->SuggestMove` and `tuple10->SuggestMove` calls in `2048.cc`'s `SuggestMove` (and around `RollOutWithTuple` if `/analyze` is used). A mutex around `Compute` alone is not enough [G2-9]; do not switch the inner reads to the const `operator[]`, which has no null check [G2-10] | M2 | Removes every table race; costs microseconds against milliseconds of search |
| P4 | Clear the connection's cache at **every request**, making the oracle stateless, **if** the real-code test in §9.2 confirms that per-move clearing gives batch-identical moves (the model says it does: 0 of 12 games diverged [G2-21, U]). Otherwise clear it on a new game: the first request, or any request whose tile sum is lower than the previous one (the sum only rises, by 2 or 4 per move) | M2 | Determinism; lets every logged (board, move) pair be replayed on its own |
| P5 | Optional: remember the last (board, move) per connection and answer a retried board identically | M2 | Safe retries |

Clearing 64 MiB costs a few milliseconds per move [U], which is fine at depth 8 (25-40 ms per move here, estimated) but noticeable at depth 6. A cheaper alternative is to XOR a per-request salt into the stored keys so old entries stop matching [U].

**Board format** [existing-code:N3; G2-16, C]:
- 16 rank characters, row-major from the top-left. 0 = empty; 1-9 for tiles 2-512; A-G for 1024-65536. A 131072 tile cannot be sent (never reached by anyone).
- The reply is one character: u, d, l, r, or g for game over.

**Do not parallelise macroxue.** d6 to d8 is worth only +3.1% [C], live play does not need more speed, and a parallel split cost strength in another engine (twenty48) [perf-engineering:V4, C]. Use the 12 threads to run 12 benchmark games at once instead.

**Still to measure in M1/M2 [U]:** first-run wall time, peak memory and table sizes on this PC; per-move p50/p95/p99/max at d6 and d8 (method: batch with `-v` under `stdbuf -oL`, timestamping each `#N:` line, which also shows whether each move came from search or a table [G1:N20]); the number of runtime table computations per game.

### 4.2 Oracle contract (all engines)

- **Transport:** a persistent TCP connection to **127.0.0.1** (not `localhost`: WSL only forwards IPv4, and `[::1]` failed) [G1:N5, N6, M].
- **Request:** `GET /move?board=<16 ranks> HTTP/1.1`, sent in one write; one request in flight; no pipelining.
- **Reply:** HTTP headers with bare LF line endings, `Content-Length: 1`, then one byte. `g` means game over. Node 24's `http.get` and `fetch` reject these replies ("Missing expected CR"); a raw `net.Socket` works, as does `http.get` with `insecureHTTPParser: true` [G2-15, C tested against a mock].
- **Latency:** Windows-to-WSL loopback measured p50 2.3 ms, p99 3.3 ms with a new TCP connection per request [G1:N6, M]; a persistent socket should be lower [U].
- **Engine requirement:** never return an illegal move. The bridge checks every move anyway (§7.3).
- **Orientation self-test before the first live move.** Each board has exactly one legal move (re-checked by hand for this edition):

  | Board | Expected move |
  |---|---|
  | `1000200010002000` | r |
  | `0001000200010002` | l |
  | `1212000000000000` | d |
  | `0000000000001212` | u |

### 4.3 EGTB oracle (M3, the ceiling track)

**What "standalone" really is** [G4:N1-N3, N29, C]:
- The v13.7.0 Windows release (41,295,863 bytes, SHA-256 matching the release notes) contains no tablebase files. Every move comes from its search, except hits in three small distilled tables compiled into the program (`L3_256`, `L3_512`, `L3_1256`).
- The release's native module is compiled for x86-64-v3 (AVX2), **not AVX-512** [G4:N2, X]. The README's AVX-512 remark applies to source builds.
- It is CPU-only, and its search cache is at most 32 MiB per player, so the GPU and the 64 GB of RAM are irrelevant to it.
- **Strength unknown:** the README's "standalone ~80% at 32768" states no game count, hardware or build [G4:N12, X].
- **Speed unknown:** estimated 2-5 moves/s per game, 6-15 moves/s across its default 3 parallel games [G4:N20, U, low confidence]. At that rate 300 games take 6-15 days and 1,200 games 25-60 days, plus about 1 GB of logs per 1,000 games [G4:N18].
- **The comparison cannot be won on the 32768 rate.** Telling 80.0% from 80.5% needs about 99,000 games per arm; against macroxue's published n = 1,000, no number of EGTB games can resolve a difference under about 3.5 points [G4:N16, C computed]. Choose on how easily it wraps, moves per second, and 65536 rate.
- **Dropped idea:** building the small on-disk tables (`L3_512`, `442_512`, `t_512`). Each costs about 2-2.5 GB of new disk plus a build, none appears in any published usage profile, and the manual says `t` tables are not used effectively on their own [G4:N6, N9, N10].

**Ways to wrap it as a board-in, move-out oracle** (read from source, not run) [G4:N21-N25]:
1. **Zero build:** `2048EndgameTablebase.exe --backend-server-child <port>` runs only its FastAPI backend. Over the WebSocket `/ws/gamer_<id>`, send `{"action":"SET_BOARD","data":{"hex_str":"<16 hex>"}}`, then `{"action":"AI_STEP"}`; the reply is `{"action":"DO_AI_MOVE_CMD","data":{"dir":"left|right|up|down"}}`. It binds **0.0.0.0** (all interfaces), so firewall it. Its search uses min(CPU count, 8) = 8 threads here. A ~100-line proxy turns this into the §4.2 contract on :8081.
2. **Python API:** `backend.ai_decision.choose_full_ai_move(...)` or `CoreAILogic.calculate_step(...)`, if the shipped `ai_core.cp312-win_amd64.pyd` imports from your own Python 3.12 with its GCC runtime DLLs (untested).
3. **WASM:** `worker.js` already speaks `{type:'calculate', board_encoded}` → `{type:'move_result', best_move:1..4}`. `perform_iterative_search` is JavaScript in `worker.js`, not a WASM export [X]. Single-threaded and shallower than the desktop AI.
- **Board encoding:** 16 hex nibbles, row-major from the top-left, log2 of each tile, 0xF = 32768 is the maximum. A real 65536 must be mapped to 0xF and left to its `resolve_32768_doubles` logic [G4:N25; soundness in live play U]. Move codes 1 = left, 2 = right, 3 = up, 4 = down.
- **Do not quote `--ai-test` 65536 rates as browser rates:** its 4-bit board cannot hold 65536, so the test harness rewrites two 32768s and adds the score itself [G4:N15, C src].

**Search details** (kept for any future EGTB work) [search:N19, N20, X]:
- Transposition table of 64-byte buckets of 8 entries, up to 32 MiB at depth 7 or more.
- A cap on 4-spawns per path: min(2d, ceil(d(1+p) + 3.72·sqrt(d·p(1−p)))); past the cap it returns the static evaluation.
- Depth 3 with more than 5 empty cells, 4 with exactly 5; raised to 6 or 7 while a merge of 256 or more is pending. Parallel tasks only at depth 5 or more.
- Time control: 0.1 s for easy positions; 0.16-0.32·big^0.25-0.4 s for hard ones; up to depth 24 with 1.2·n^0.25 s for messy ones; depth 20-60 with 1.0 s near 65536 (board sum 65,260-65,380). After a timeout the time ratio is multiplied by 1.03. `--ai-test` defaults to a time ratio of 2.1 against the GUI's 1.0 [G4:N14].
- **E2:** time ratio 2.1 vs 4.2. **E3:** enable the 65,380-65,500 board-sum band (depth up to 33/60, 0.8 s), which is dead code today because a later if/elif chain overwrites it. Both only matter if EGTB is ever adopted.

**Full tables (M3b):** see §10 and R2. The four SOTA tables have no published individual sizes; the author's only figure for the set is "10TB+ space and 128GB+ RAM" [G5-1, G5-2, C]. Scaling rules from the manual put unpruned sizes at roughly 400 / 40 / 35 / 10 TB for free12-2048 / free11-2048 / 4442f-2048 / free11-512, so 10 TB is only reachable with the author's pruning [G5-7, U]. free12-2048 alone took about 15 days on a 16-core Ryzen 9 9950X with 128 GB [G5-3, C,S]; on this PC's CPU (about 2.5-2.7× slower multi-threaded) the four-table set is an estimated 7-9 weeks [G5-26, G5-27, U]. No copy can be downloaded, and the author's online lookup service is token-metered (one free12 lookup costs 500 of a public account's 512 weekly tokens), so it cannot drive a bot [G5-13 to G5-15, C].

### 4.4 Optional challenger: own Rust engine (M4, MIT licence)

**Representation and move generation:**
- **Board:** a u64 of 4-bit cells, plus a u16 plane for tiles of 65536 and up [perf-engineering:N27, C]. Search always runs on the downgraded board.
- **Move generation:** two 65,536-entry u16 row tables plus a transpose and a reward table. Measured at 0.84-1.19 G moves/s on one thread on this PC [perf-engineering:N8, M,X], so it is not the bottleneck.

**Search:**
- Expectimax: max nodes take the legal move with the best reward plus chance value; chance nodes cover every empty cell, a 2 at p = 0.9 and a 4 at p = 0.1; leaves take the network's value of the afterstate (the board after the move, before the spawn).
- Cutoffs: paths with cumulative probability below 1e-4 are cut; the same 4-spawn cap as EGTB.
- Depth by empty cells (Guei-ply, starting values): 8 or more empty → 3; 5-7 → 4; 3-4 → 5; 2 or fewer → 6. Add 1 while a merge of 256 or more is pending.
- Iterative deepening: start at 2-ply; throw away any iteration the deadline cuts off; do not start a new iteration if (last iteration time × 30) exceeds the time left, since nodes grow about 30× per ply [ntuple-td:N23, C].
- Time budget per move (starting values, tuned by A/B): 30 ms with 6+ empty cells and no pending merge; 150 ms with 3-5 empty or a 32768 on the board; 400 ms with 2 or fewer empty; 1 s near 65536. After a timeout, multiply by 1.03. Expected mean 80-120 ms per move [U].
- Tile-downgrading at the root only, when a 32768 or larger is present and some smaller value is missing; the best thresholds were 32768 to 32768+8192 [ntuple-td:N5, X].

**Transposition table:**
- Shared and lock-free, 2 GiB: 2^27 entries of 16 bytes, 4 per 64-byte bucket. Each entry stores key XOR data, so a half-written entry is detected and ignored [perf-engineering:N26, C].
- Key: the canonical board (minimum over its 8 symmetries) plus depth. Replacement keeps deeper entries first, then newer ones. Kept across moves, cleared at the start of each game.
- Keep it at 4 GiB or less: on this PC a 16 GiB table cut 12-thread probe throughput by 34-42% compared with 4 GiB [perf-engineering:N14, X].

**Threads:**
- In the browser: split each move's search two plies down (about 100-200 tasks) on a 12-thread work-stealing pool. Offline: one game per thread.
- A parallel split lowered scores in twenty48 [perf-engineering:V4, C], so parallel search must pick the same move as serial search on 10,000 test positions, and parallel vs serial is A/B tested at equal wall time.

**Leaf evaluation:**
- 64 independent scalar loads per evaluation, with indices from PEXT (1 per cycle on this CPU) [perf-engineering:N3, C]. No AVX-512 gathers (81 µops, about 16.5 cycles each) [perf-engineering:N4, C]. No software prefetch: it measured 9-37% slower here [perf-engineering:N10, M].
- Measured 9-13 M evaluations/s per thread on game boards and 31-47 M/s on 6-12 threads [perf-engineering:N9, N12, M,X]. Those boards came from a weak player (top tile 1024); late-game boards will be somewhat slower [U].

**Router variants** (the only way GPU-trained networks could ever affect the score): the challenger plays until the first 16384 (variant 1) or until a 32768+16384 board (variant 2), then macroxue takes over. Ship a router only if it beats the champion by more than the confidence interval.

**Engine gate:** before any router A/B, the challenger alone must reproduce Logan v2's published numbers within the CI: 565,703 and 58.6% at 32768 at Guei 3-ply; 589,335 and 62.5% at Guei 4-ply [ntuple-td:N25, C].

---

## 5. Evaluator and training spec

### 5.1 Production: no training needed

macroxue's evaluator is a hand-built row heuristic plus the Tuple10 and Tuple11 tables, computed by exhaustive expectimax as play first needs them.

| Tables | RAM during first build | Saved on disk | First build (Xeon 2.3 GHz) | Status |
|---|---|---|---|---|
| Big (`2048b`) | ~27 GB | ~18 GB (up to ~27 GB with `-s 0`) | 20-25+ minutes | [search:N5, G1:N10, C,S] |
| Small (`2048`) | ~5 GB | ~3 GB | 4-8 minutes | [C,S] |

### 5.2 Challenger weights: LoganBradley787 v2 (download, MIT licence)

- **Network:** 2 stages × 8 six-cell tuples × 18 values per cell: 18^6 = 34.0M weights per tuple, 272M per stage, 1.09 GB per stage in float32, 2.18 GB in total [ntuple-td:N25, N26, C].
- **Stages:** stage 2 starts at the first board holding a 16384.
- **Files:** `2048-ntuple-v2-stage1.bin.xz` (334,939,708 bytes) and `...stage2.bin.xz` (334,294,656 bytes), with a SHA256SUMS file [ntuple-td:N26, C].
- **Published strength:** 589,335 ± 12,170 and 62.5% at 32768 at Guei 4-ply with downgrading; 565,703 and 58.6% at Guei 3-ply; both over 1,000 games [C].
- **Keep the native 18-value layout until the engine gate passes.** Converting to 16-value tables would halve memory and allow PEXT on nibbles, but only after the gate, to avoid conversion bugs. The README does not list the tuple shapes; read them from Logan's C source [U].
- **Second opinion, if wanted:** moporgic's single-stage 8x6 networks (Hugging Face 1.61 GB with TC tables, MIT; or the 2019 moporgic.info file, 332 MB compressed, which was very likely trained with optimistic initialisation). Neither has documented scores; expect roughly the single-stage figures, 370k at 1-ply and 475k at 3-ply [ntuple-td:N7, existing-code:V5, U].

### 5.3 Own training (optional; only if M4's router A/B shows the n-tuple path helps)

| Item | Specification | Source / status |
|---|---|---|
| Tuples (cells 0-f, row-major) | `012456 456789 012345 234569 01259a 345678 134567 01489a` (Matsuzaki), each under all 8 symmetries: 64 features | [ntuple-td:N8, C] |
| Cell encoding | 4-bit (16 values); downgrading covers 65536 | [C] |
| Weights | 2 stages × 8 × 16^6 = 268.4M; 1.07 GB to play, 3.2 GB while training with TC (12 B per weight) | [ntuple-td:N9, C] |
| Algorithm | Afterstate TD(0) with optimistic initialisation, V_init = 320k spread over 64 features (5,000 per weight) | [ntuple-td:N3, C] |
| Learning rate | Fixed α = 0.1 for the first 90% of each stage, then TC learning (α = 1.0, adaptive per weight) for the last 10% | [C] |
| Stages | Stage 1: 100M episodes from the start. Stage 2: 100M episodes from about 1M boards saved at their first 16384 | [ntuple-td:N4, C] |
| Exploration | None. ε = 0.01 drove the 32768 rate to 0% | [ntuple-td:N24, C] |
| Parallelism | Lock-free threads, but single-threaded for the first ~1M episodes, because lock-free writes corrupt a fresh network | [gpu-nn:G4, C] |
| Monitoring | Every 1M episodes, 100k test games at 1-ply | [C] |
| Final gate | 100k paired games at 1-ply, then 1,200 paired games at 3-ply against Logan v2 | plan |
| Tools | Logan's trainer (MIT, WSL2; already does the stage-2 restart). Cross-check with TDL2048+ (MIT): `./2048 -n 8x6patt=320000/norm -t 90000 -a 0.1`, then `-t 10000 -a 1.0` (10× the README's example; `-t` counts thousands of episodes). TDL2048+'s stage-2 procedure (`-@ 0,16384`) is unverified | [ntuple-td:N11, C]; [U] |
| Compute | Guei: 200M episodes in 66 h on a 20-core Xeon E5-2698 v4 [C]. Logan: 107 h [C]. Estimate here: 3-5 days [U]. TDL2048+ compiled and linked here but was never run, so first measure its training moves/s on this CPU (also the M5 gate baseline) | [U] |
| Memory | 3.2 GB of RAM on the CPU route | [C] |

**Expected gain over Logan v2's weights: small.** Search depth plus downgrading recovers much of the training gain; in Guei's ablation, removing optimistic initialisation costs about 5% at 6-ply [ntuple-td:V5, C].

**Variants worth an A/B only after the baseline works:** 12x6 edge tuples (+4 points at 32768 at 1-ply, a tie at 3-ply) [ntuple-td:N28, C]; SWA with cyclic TC (a 1-stage network matches the 2-stage) [ntuple-td:N22, C]; a third stage (under 2% gain) [ntuple-td:N4, C].

---

## 6. Using the GPU and the 64 GB of RAM

### 6.1 RAM (63.7 GiB visible [M])

| Phase | What uses it | Size | What it buys | Status |
|---|---|---|---|---|
| Always | Windows plus your usual apps | ~21 GB, measured once with WSL stopped (42.5 GB free) | — | [G1:N4, M] |
| Live play | Bot Chrome, all processes | 0.7-1.5 GB private; JS heap 27-65 MB with no upward trend over 15k moves | — | [G3:N19, N20, M] |
| Live play | WSL VM: macroxue table files in the page cache | up to ~18 GB (the saved file size) | 711,769 vs 647,347 average and 80.5% vs 72.1% at 32768 against the small tables (partly code changes) | [C,S] |
| Live play | One `2048b` process | 0.43 GiB at startup, plus copy-on-write growth of at most ~0.2 GB per 25k-move game, plus any runtime table computations (unbounded) | — | [G1:N14, N16, N17, C src; growth U] |
| First run | Table computation | up to ~27 GB ("27GB of free memory") | builds the tables once | [C,S] |
| Benchmarks | 12 independent batch processes | ~26 GB or less in total: 12 × 0.45 GB + up to 12 × 0.2 GB + one shared ~18 GB page cache | 12 games at once; the CPU, not RAM, is the limit | [G1:N18, U estimate] |
| Ceiling | `.wslconfig memory=36GB` | a cap, not a reservation | leaves ≥27.7 GB for Windows | plan |
| Challenger (M4) | Logan v2 weights; transposition table | 2.18 GB (1.07 GB if converted); 2 GiB (4 GiB at most) | the n-tuple evaluator | [C]; 16 GiB TT is 34-42% slower [X] |
| Training (M5) | TC training on the CPU | 3.2 GB | — | [C] |
| EGTB full tables (M3b) | Table generation | author used 128 GB; 64 GB plus a large pagefile is "plausible but unproven" | the EGTB strength figures | [G5-11, U] |

**Why the WSL cap is 36 GB, not 40 or 48:** with Windows and your apps at about 21 GB, a 40 GB cap would leave about 2.5 GB for the host once the VM filled [G1:N4]. The VM needs about 19-20 GB for live play and up to about 27 GB for the one-time first build, so 36 GB covers both while leaving the host at least 27.7 GB. (G2 suggested 48 GB; that would starve Windows.) Close heavy apps during the first build.

**Memory notes:**
- Random-access latency here is about 86 ns at 512 MiB and 102-110 ns at 4 GiB [perf-engineering:V1, M]. An earlier claim of a sharp jump at 12 MiB was refuted and is not used.
- Large pages are optional and only matter for the challenger. They need SeLockMemoryPrivilege, granted once from an admin process, then log off and on. Reported gains range from about 0% to 22% [perf-engineering:N28, N29, C].

**What the 64 GB really buys:** the ability to build and hold macroxue's big tables. With 16-32 GB you would be limited to the small tables (647,347 / 72.1%, 2019 code). Beyond that, extra RAM adds no strength to this plan; EGTB's full tables would need more RAM *and* terabytes of disk.

### 6.2 The GPU, role by role

The GPU has 8 GB of memory, of which the desktop used 0.7-0.9 GB [M, nvidia-smi].

| Candidate role | Verdict | Reason |
|---|---|---|
| Tree search on the GPU | Reject | Expectimax is branchy and bound by cache latency; the top engines are CPU-only [search:N23, C]. Kernel launches on Windows are reported at 5-20 µs [gpu-nn:G33, forum anecdote, U] |
| Neural evaluator (CNN, MuZero) | Reject | CNN: 406,927 at 3-ply after 240 h of training, against 563,316 for n-tuple at 3-ply; a deep network is 160-380× slower per greedy move [gpu-nn:G17, C]. Stochastic MuZero: about 510k for about 8 V100-days per run [gpu-nn:G11, C] |
| Batched n-tuple leaf evaluation | Reject unless profiling shows leaves take more than half the search time | At best 1.5-3× per move [U], about a third of a ply, about +1% (5- to 6-ply was worth +2.7% [C]); too small for 1,000 games to detect |
| EGTB table generation (CUDA) | Reject | No CUDA backend exists in any release; the experiment was removed from the repo in October 2026. It handles only one table family (no 4442f, no pruned tables), writes no file the app can read, and its smallest tested setup used more than 8 GB on a 16 GB card. Best measured gain: 2.56× total on an RTX 4080 SUPER for free10-512 [G5-16 to G5-22, G5-24, C] |
| WebGPU solver inside the page | Reject | WGSL has no 64-bit integers, and play2048.co is not cross-origin isolated [gpu-nn:G30, browser:N15, C] |
| n-tuple TD trainer (CUDA via CuPy) | **Keep: optional and gated (M5)** | The only real job. Speed on this GPU is unmeasured; estimates are 8-26M moves/s [gpu-nn:G8, U]. Its value is training while the CPU is busy with other work |
| Drawing the visible Chrome canvas | Happens automatically | The GPU process used 337-888 MB during the live game [G3:N20, M] |

**How the kept trainer works:**
- 65,536 games run in parallel, one per GPU thread, with bitboard moves held in registers.
- Updates are synchronous minibatches: per-weight TD-error sums and hit counts are collected with 64-bit atomicAdd, then applied as W += α·D·min(1, 4/C) [ntuple-td:N29, C].
- One stage at a time needs 134.2M × 20 B ≈ 2.7 GB of VRAM (value, accumulator and TC state).
- Training starts from a network first trained on the CPU, because massively parallel writes corrupt a fresh network.
- The code must be our own, written from the published method: Duck-luv-pie's code has no licence.

**Gate (one day):**
1. Measure the CPU baseline first: TDL2048+ training moves/s for the same 8x6 network on 12 threads. It was compiled here but never run, so no baseline exists yet [critic].
2. Adopt the GPU trainer as the default only if it reaches at least 2× that baseline.
3. Use it as a background trainer if it reaches at least 8M moves/s and its networks match CPU-trained ones at 1-ply over 100k games.

**Expected score gain from the GPU: about 0.**

### 6.3 Not worth doing

- Installing PyTorch or JAX (JAX has no native Windows GPU support) [gpu-nn:G26, C].
- MuZero, PPO or DQN training; distilling a search player into a CNN (best result 93,830) [gpu-nn:G16, X].
- A transposition table larger than 4 GiB; parallelising macroxue; n-tuple networks larger than the 2-stage 8x6.
- A pure in-page WASM solver (§12); GPU-built endgame tables (above).

---

## 7. Browser bridge for play2048.co

### 7.1 Verified site details (live bundle `index-CvgSUfEN.js`, fetched 18 Dec 2026, byte-identical on re-fetch [G3:N12])

| Item | Verified fact | Status |
|---|---|---|
| Route | `/classic` is the original game: no undo and an empty power-up set. `/` and `/plus` have power-ups; never use them | [browser:N13, X] |
| Rendering | Svelte app; pixi.js draws on a canvas, through an OffscreenCanvas worker (main thread on Firefox). No DOM tiles to scrape | [browser:N1, C] |
| Input | One window `keydown` listener in the capture phase, reading `e.code` (arrows, WASD, HJKL). Ignores keys with modifiers held and keys typed into a focused INPUT or TEXTAREA; focus on a button does not block arrows (confirmed over ~14,000 moves). No isTrusted, webdriver or rate checks | [browser:N2; G3:N16, C] |
| Move timing | Moves apply synchronously. Ignored only in the gameWon, gameOver and selecting states, or while a modal is open. The 250 ms animation is decoupled from game state | [browser:N4, C] |
| Rules | 2 start tiles; each spawn goes to a uniformly random empty cell, a 2 if rng < 0.9, else a 4; a tile spawns only if something moved. GameWon fires once per game, at the first 2048 | [browser:N5; G3:N22, C] |
| State store | A module export (hashed name, currently `P`) with subscribe, move, activatePowerup, cancelPowerup, select, continueAfterWin, reset, resetWithConfirm, sanitize, _action, _import. `import()` of the page's module script returns the same instance | [browser:N8, C live] |
| State shape | `state` ∈ fresh, playing, gameOver, gameWon, selecting; `board[y][x]` is null or `{id, value, position}`; also `moveCount`, `score`, `_rng` (the seed; never read it) | [browser:N6, C] |
| Storage | The classic page keeps the game in localStorage in an obfuscated form, written on every state change. The bot does not read it | [browser:N7, C live] |
| Reload | Restores the exact board, score, moveCount, state and game id: 5 of 5 (4 mid-game, 1 on the win screen), 0.17-0.36 s; the injected init script re-attaches by itself | [G3:N17, N18, M] |
| Win dialog | Confirmed live: "You Win", with "Keep Going" and "Start Over". Keep Going carries an autofocus attribute but is **never focused**: focus stays on BODY or the welcome toast. A trusted Enter alone left the state at gameWon in 3 of 3 tries. Calling the button's `.focus()` then a trusted Enter worked (5 ms). Arrow keys on the win screen are dropped. "Start Over" opens the confirm-reset modal | [G3:N4-N6, M] |
| Game-over dialog | "Play Again" button; clicking it starts a fresh game | [browser:N12, C live] |
| Welcome toast | On every load in a fresh profile, "Welcome to 2048!" takes focus on its "Play Tutorial" button, whose action navigates to /tutorial (pressing Enter after a reload left the classic game). In a returning profile it says "Welcome back!" with "What's New", which opens a modal. It persists until closed | [G3:N15, M] |
| Modal lock | 9 modals exist; while any is open, moves are silently dropped (20 trusted arrows dropped in a live test). None opens on /classic without a user action. Escape does not close them. The lock is not exported; detect it with `[aria-modal="true"]` | [G3:N10, N11, N13, C/M] |
| N and R keys | Work only when the header "New Game" button is rendered (window about 1,384 px wide or more). At game over they start a new game with no confirm; mid-game they open the confirm modal, which locks input. **Never send them during play** | [browser:V1; G3:N11, X] |
| Consent banner | `#cmpwrapper` with an open shadowRoot; `.cmpboxbtnno` is "Reject All". Keys still register while it is open | [browser:N11; G3:N14, C] |
| Ads | Google Ad Manager units refresh often (sticky_sidebar 34 times, adhesion 14 times in 16.5 min). The adhesion banner fills the bottom 90 px, directly below Keep Going. In 3 of 5 ads-on runs the win and game-over screens fell into a "layout runaway": button positions jumped as far as y = 33,554,456 and the page went blank. Unguarded clicks then hit "Start Over" (confirm modal) or an ad, which navigated the tab off the site. Not seen in the one ads-blocked run; cause unknown | [G3:N7, N8, N24, M] |
| Window occlusion | With another window covering the bot window, the page went "hidden" despite `--disable-backgrounding-occluded-windows`: rendering stopped and CDP mouse events stalled 6.5-8.4 s; keys still worked. `--disable-features=CalculateNativeWinOcclusion` kept it visible in one trial | [G3:N21, M; fix U] |
| Tabs | Saved stores sync across tabs; a second play2048 tab in the bot profile would share and overwrite the game. One tab only | [G3:N23, C src] |
| Speed | Headful, ads on: key-to-state p50 0.67 ms, p99 1.31 ms, max 39.8 ms over 14,947 moves. Headless: the renderer failed at about 890 moves/s and stayed healthy at 489 moves/s or less | [G3:N3, M; browser:N9, V3, C/X] |
| Page health | Over a 16.5-minute, 14,947-move game: no memory leak, 0 page errors, 0 WebGL context losses, 0 error overlays | [G3:N19, N25, M] |
| Headers | CSP is only `frame-ancestors`; the page is not cross-origin isolated (no SharedArrayBuffer) | [browser:N15, C] |
| Cheat hooks to avoid | `_import`, `_action`, forcedSeed and debug-seed stores, `_rng` and `seedrandomState` | [browser:V4, C] |
| Chrome rules | Since Chrome 136, remote debugging needs a non-default `--user-data-dir`. Since Chrome 142, a page calling localhost triggers a permission prompt, which CDP from outside the page avoids | [browser:N19, N20, C] |
| Redeploy | The bundle says /plus is "Available until 31 December 2026", so a new bundle (new hashed names, maybe a changed store) is likely in early January | [browser:N13, C; timing U] |

### 7.2 Method

The Node 24 bridge is a CDP client. It:
1. Installs an init script with `Page.addScriptToEvaluateOnNewDocument`.
2. Receives state through `Runtime.addBinding`.
3. Asks the oracle for a move over one persistent localhost socket.
4. Checks the move is legal, then presses the key with `Input.dispatchKeyEvent` (rawKeyDown, then keyUp, with code/key `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` and windowsVirtualKeyCode 38/40/37/39). These arrive as trusted events [browser:N3, C].

No extension and no npm packages are needed, and Chrome shows no local-network prompt. The classic page also keeps the game in localStorage in an obfuscated form; the bot does not read it. Do not read the renderer worker's messages: they stop when the renderer fails [browser:N10, C].

### 7.3 Code sketch

This sketch has not been run; M1 turns it into the real tool. Compared with the judge's draft it adds a legality check on every engine move, treats a "game over" reply during play as a desync, focuses Keep Going before pressing Enter, and clicks only buttons that pass a hit test.

```js
// C:\bot\bridge.mjs - SKETCH, not yet run (Node 24, no npm packages).
// Needs: Chrome with --remote-debugging-port=9222 --user-data-dir=C:\bot\chrome-profile on https://play2048.co/classic,
// and `./2048b -S 8080 -d 8` (no -I) listening on 127.0.0.1:8080 inside WSL2 Ubuntu.
import net from 'node:net';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (ev, o = {}) => console.log(JSON.stringify({ t: Date.now(), ev, ...o }));        // JSONL log

// ---- CDP plumbing ---------------------------------------------------------------------------------
const tabs = await (await fetch('http://127.0.0.1:9222/json')).json();
const tab = tabs.find(t => t.type === 'page' && t.url.startsWith('https://play2048.co/classic'));
if (!tab) throw new Error('open https://play2048.co/classic (one tab only) in the bot Chrome first');
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
let seq = 0, latest = null; const waiting = new Map();
ws.addEventListener('message', ({ data }) => {
  const m = JSON.parse(data);
  if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); }
  else if (m.method === 'Runtime.bindingCalled' && m.params.name === 'botState') latest = JSON.parse(m.params.payload);
});
const cdp = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq; waiting.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression =>
  (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;

// ---- Injected at document start: subscribe to the game's own store; export only legal information ----
const INIT = `addEventListener('DOMContentLoaded', async () => {
  const mod = await import(document.querySelector('script[type=module]').src);   // same instance as the page's
  const store = Object.values(mod).find(v => v && v.subscribe && v.move && v.sanitize && v.continueAfterWin);
  // Only two non-move handlers are reachable from outside, both logged fallbacks: the Keep Going button's
  // own handler, and a new game after game over. move, _import and _action are never exposed.
  window.__bot = { continueAfterWin: () => store.continueAfterWin(), reset: () => store.reset() };
  store.subscribe(s => botState(JSON.stringify({ state: s.state, score: s.score, moveCount: s.moveCount,
    ranks: s.board.flat().map(t => t ? Math.log2(t.value) : 0) })));             // s._rng is never read
});`;
await cdp('Runtime.enable'); await cdp('Page.enable');
await cdp('Runtime.addBinding', { name: 'botState' });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
await cdp('Page.reload');                                   // the saved game reloads exactly (5 of 5 live tests)

// ---- Oracle: one persistent raw socket, one request in flight (Node's http/fetch reject bare-LF replies) ----
const RANK = '0123456789ABCDEFG';                           // G = 65536
const eng = net.connect(8080, '127.0.0.1'); eng.setNoDelay(true);   // 127.0.0.1, not localhost: [::1] is not forwarded
let ebuf = '', ewait = null;
eng.on('data', d => {
  ebuf += d; const m = ebuf.match(/Content-Length: 1\r?\n\r?\n([udlrg])/);
  if (m && ewait) { ebuf = ebuf.slice(m.index + m[0].length); const w = ewait; ewait = null; w(m[1]); }
});
for (const ev of ['error', 'close']) eng.on(ev, e => { log('engine.' + ev, { msg: e?.message }); process.exit(2); });  // M1: pause and alert
const ask = ranks => new Promise((res, rej) => {
  if (ewait) return rej(new Error('a request is already in flight'));
  if (ranks.some(r => r > 16)) return rej(new Error('tile above 65536'));
  ewait = res;                                              // the whole request in ONE write; no pipelining
  eng.write(`GET /move?board=${ranks.map(r => RANK[r]).join('')} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
});

// ---- Trusted input ----------------------------------------------------------------------------------
const KEY = { u: ['ArrowUp', 38], d: ['ArrowDown', 40], l: ['ArrowLeft', 37], r: ['ArrowRight', 39] };
async function key(code, vk, text) {
  await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: code, code, windowsVirtualKeyCode: vk, ...(text && { text }) });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: code, code, windowsVirtualKeyCode: vk });
}
const press = dir => key(...KEY[dir]);
async function guardedClick(label) {        // click only a button that is in view, not moving, and really hit-tested
  for (let i = 0; i < 30; i++) {           // up to ~3 s: with ads on, these buttons can "run away"
    const p = await evaluate(`(async () => {
      const b = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === ${JSON.stringify(label)});
      if (!b) return null;
      const a = b.getBoundingClientRect(); await new Promise(r => setTimeout(r, 100)); const c = b.getBoundingClientRect();
      const x = c.x + c.width / 2, y = c.y + c.height / 2;
      const ok = a.x === c.x && a.y === c.y && x > 0 && y > 0 && x < innerWidth && y < innerHeight
                 && b.contains(document.elementFromPoint(x, y));
      return ok ? { x, y } : null; })()`);
    if (p) {
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p });
      for (const type of ['mousePressed', 'mouseReleased'])
        await cdp('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
      return true;
    }
    await sleep(100);
  }
  return false;
}
async function keepGoing() {                // Enter alone fails: the button is never focused by the page
  const focused = await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === 'Keep Going');
    if (!b) return false; b.focus(); return document.activeElement === b; })()`);
  if (focused) await key('Enter', 13, '\r');
  for (let i = 0; i < 5 && latest.state === 'gameWon'; i++) await sleep(100);
  if (latest.state === 'gameWon') { log('keepGoing.fallback'); await evaluate('window.__bot.continueAfterWin()'); }
}

// ---- Rules model, shared with the offline harness (ranks: 0 empty, r = tile 2^r, row-major) ------------
function slide(line) {
  const t = line.filter(Boolean), out = [];
  for (let i = 0; i < t.length; i++) if (t[i] === t[i + 1]) { out.push(t[i] + 1); i++; } else out.push(t[i]);
  while (out.length < 4) out.push(0); return out;
}
const LINES = { l: i => [0, 1, 2, 3].map(c => 4 * i + c), r: i => [3, 2, 1, 0].map(c => 4 * i + c),
                u: i => [0, 1, 2, 3].map(r => 4 * r + i), d: i => [3, 2, 1, 0].map(r => 4 * r + i) };
function afterstate(b, dir) {
  const a = b.slice();
  for (let i = 0; i < 4; i++) { const k = LINES[dir](i); slide(k.map(j => b[j])).forEach((v, n) => { a[k[n]] = v; }); }
  return a;
}
const identity = (ranks, n4) => ranks.reduce((t, r) => t + (r ? 2 ** r * (r - 1) : 0), 0) - 4 * n4;
function spawnIsFour(prev, dir, s) {        // new board must equal the predicted afterstate plus exactly one 2 or 4
  const a = afterstate(prev.ranks, dir), diff = [];
  s.ranks.forEach((r, k) => { if (r !== a[k]) diff.push(k); });
  if (s.moveCount !== prev.moveCount + 1 || diff.length !== 1 || a[diff[0]] !== 0 || ![1, 2].includes(s.ranks[diff[0]]))
    throw new Error(`desync at move ${s.moveCount}`);
  return s.ranks[diff[0]] === 2 ? 1 : 0;
}
async function stalled(s) {                 // M1 replaces this with the escalation ladder in section 7.5
  const info = await evaluate(`({ modal: !!document.querySelector('[aria-modal="true"]'),
    href: location.href, visibility: document.visibilityState })`);
  log('stall', { moveCount: s.moveCount, ...info });
  throw new Error('move not registered after 1 s; paused');
}

// ---- Main loop: one key per state, never ahead of the page ---------------------------------------------
const MIN_MS = 1000 / 60;                   // display cap 60 moves/s; hard limit 200
let prev = null, lastDir = null, n4 = 0, sent = -1, sentAt = 0;
for (;;) {
  const s = latest;
  if (!s) { await sleep(5); continue; }
  if (s.state === 'gameWon') { await keepGoing(); continue; }
  if (s.state === 'gameOver') {
    log('gameOver', { score: s.score, moves: s.moveCount, top: 2 ** Math.max(...s.ranks) });
    prev = null; sent = -1;
    if (!await guardedClick('Play Again') && latest.state === 'gameOver') { log('playAgain.fallback'); await evaluate('window.__bot.reset()'); }
    for (let i = 0; i < 20 && latest.state === 'gameOver'; i++) await sleep(100);
    continue;
  }
  if (s.moveCount === sent) {               // our key has not registered yet: never send a second one
    if (performance.now() - sentAt > 1000) await stalled(s); else await sleep(1);
    continue;
  }
  if (prev) n4 += spawnIsFour(prev, lastDir, s);
  else n4 = (identity(s.ranks, 0) - s.score) / 4;           // new game, or attaching mid-game after a crash
  if (!Number.isInteger(n4) || n4 < 0 || identity(s.ranks, n4) !== s.score) throw new Error(`score identity failed at move ${s.moveCount}`);
  const t0 = performance.now();
  const dir = await ask(s.ranks);
  if (dir === 'g') throw new Error(`desync: engine says game over, page says ${s.state} at move ${s.moveCount}`);
  if (afterstate(s.ranks, dir).every((v, k) => v === s.ranks[k])) throw new Error(`illegal engine move ${dir} at move ${s.moveCount}`);
  log('move', { n: s.moveCount, board: s.ranks.map(r => RANK[r]).join(''), dir, ms: +(performance.now() - t0).toFixed(1) });
  await press(dir); prev = s; lastDir = dir; sent = s.moveCount; sentAt = performance.now();
  await sleep(Math.max(0, MIN_MS - (performance.now() - t0)));
}
```

**Left out of the sketch, to be built in M1:**
- the escalation ladder for stalls (§7.5), with a MutationObserver on `[aria-modal="true"]`;
- the four oracle orientation tests (§4.2) before the first live move;
- a screenshot on game over, and health sampling every 1,000 moves (`Performance.getMetrics`: alert if the JS heap exceeds ~150 MB or DOM nodes exceed ~15k) [G3 recommendations];
- reconnecting to the engine (only after the M2 patches make a racing old thread harmless);
- a CLI for the engine address and the move-rate cap.

### 7.4 Moves per second

- **Browser side:** key-to-state p50 0.67 ms headful [G3:N3, M]; the browser could take hundreds of moves per second, so the engine sets the pace.
- **Bridge overhead:** about 1-3 ms per move (loopback round trip plus key delivery) [G1:N6, G3:N3, M].
- **Engine side:** macroxue d8 averages 58.8 ms per move on the reference Xeon, with per-game rates of 11.2-20.8 moves/s [G1:N22, C]. On this PC's CPU an estimated 25-45 moves/s per process [G1:N28, U], so about 20-40 moves/s live, or 10-21 minutes per typical game, with a long tail (the slowest published d8 game took 2,611 s on the Xeon).
- **What the live test showed:** with the weaker nneonneo engine, pace was 25-32 moves/s early and 10-14 late, 15.1 overall, limited by the engine every time; the 60/s cap was never reached [G3:N2, M].
- **Caps:** display mode 60 moves/s so the 250 ms animations stay readable; hard limit 200 moves/s, safely below the ~890 moves/s headless renderer failure [browser:V3, C]. Benchmarks run offline, never in the browser.

### 7.5 State machine and failure handling

| State or event | Action |
|---|---|
| `fresh` or `playing` | Ask the oracle, check legality, press the key, wait for `moveCount` to increase by one. Never send a second key before the first registers |
| No state change 1 s after a key | Escalation ladder: (1) re-read the state from the store; (2) check for a modal with `[aria-modal="true"]`: for the confirm-reset modal, guarded click on "Cancel"; for others, a guarded click on the dialog's close button (Escape is ignored by design); (3) check the route: the location must be `https://play2048.co/classic`, else navigate back (the per-mode save should restore the game; inferred from code [G3 open question, U]); (4) `Page.reload`; (5) pause and alert. Never play blind |
| `gameWon` | Focus the Keep Going button with `.focus()`, confirm it is focused, press a trusted Enter. If still `gameWon` after 500 ms, call `continueAfterWin()`, the button's own click handler, and log it (worked in 3 of 3 tries, even with a modal open) [G3:N5, N9, M]. Never send a bare Enter or Space, never click stored coordinates |
| `gameOver` | Log score, moves, top tile and a screenshot. Guarded click on "Play Again". If not clickable within 3 s: KeyN only if the state is still `gameOver` and the header New Game button is rendered; otherwise `reset()` (logged). Never N or R during play |
| Engine says `g` while the page is playing, engine move would not change the board, afterstate or score-identity mismatch | Pause the bot, dump the last 50 states, alert. Never play blind |
| Oracle slow | Log every move over 1 s (probably a runtime table computation). At 30 s, alert but keep waiting on the same socket: opening a second connection while the old thread still searches creates exactly the race in §4.1 |
| Socket error or engine crash | Pause. Before the M2 patches: restart the server, then reconnect. After P2/P3: reconnect directly. The page keeps the game, so nothing is lost |
| Chrome or bridge crash | Relaunch Chrome, reload /classic. The game reloads exactly (5 of 5 live tests), and the bridge attaches mid-game using the (Σ − score)/4 check [G3:N17, M] |
| Site redeploy (store not found) | The self-tests fail loudly. The store is found by its methods, not its name. Re-run all self-tests after 1 January 2027 |

**Long runs:**
- Launch Chrome with `--disable-features=CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding` [G3:N21; the first flag is from one trial, U]. Log `document.visibilityState` at each health check.
- Use a 1400 × 1000 window (the tested size; it also renders the header New Game button).
- Keep exactly one play2048 tab in the bot profile.
- Close the welcome toast and reject the consent banner once by hand in the bot profile; both choices persist.
- Optional, your call: block ad domains for the bot profile with `Network.setBlockedURLs`. The one ads-blocked run had a stable layout and no third-party frames, but it also removes the site's ad revenue for those sessions. With ads on, the store-handler fallbacks above cover the win and game-over screens.
- Never sign in to anything in the bot profile: the debugging port gives local programs full control of it.

### 7.6 Legitimacy rules (hard-coded)

- Play only `/classic`: no undo and no power-ups.
- Only the 16 tile values, the score, the move count and the game state leave the page.
- Never read `_rng` or `seedrandomState`.
- Never call `move`, `_import` or `_action`, and never touch the forced-seed or debug stores. The only store handlers the bot may call are `continueAfterWin` (what the Keep Going button itself runs) and `reset` after a game is over, each as a logged fallback.
- Never press Digit1-3, N, R or Escape during a game.
- Moves are sent only as real key events.

### 7.7 Clones and fallbacks

- **Adapter interface:** `readState`, `sendMove`, `onWin`, `onGameOver`, `restart`.
- **classic.play2048.co and gabrielecirulli-derived clones** [browser:N16, V2, C]: read the plain localStorage `gameState` JSON (note that `cells[x][y]` is column-major); send keys with `windowsVirtualKeyCode`; on a win click `a.keep-playing-button`; after game over click `a.retry-button`. Pressing R mid-game opens a native `confirm()`, so never send R; handle `Page.javascriptDialogOpening` anyway.
- **Unknown clones:** scan `setItem` values for a 4×4 numeric grid.
- **Last resort:** screen capture, at 13-63 ms per frame [browser:N18, U].
- **Development:** build the classic adapter against a local copy of the scriptex/2048 clone first, so the live site is not hammered during development.
- **Alternatives to CDP, only if CDP is ever blocked:** a Tampermonkey userscript talking to `ws://127.0.0.1` (one-time loopback permission; Chrome 138+'s per-extension "Allow User Scripts" toggle) [browser:N20, N23, C], or an MV3 extension with native messaging (more setup).
- **Fallback engine already proven on this PC:** nneonneo's `2048.dll`, built natively with TDM-GCC 10.3, drove the 14,947-move live game [G3:N1, existing-code:N16, M]. It is weaker (36% at 32768, cannot hold 65536) but needs no WSL, so it can stand in if the WSL build is blocked.

---

## 8. Toolchain and setup on this PC, step by step

**What is already present** [M] [gpu-nn:V1, G27; browser:N26; G1:N1-N4]:
- WSL2 with **Ubuntu** (stopped, **with no g++, gcc or make**; sudo needs your password). **Ubuntu is not the default WSL distribution**, so every command must say `wsl -d Ubuntu`. No `.wslconfig` exists yet; the VM defaults to 31.2 GiB of memory and 8 GiB of swap, with every CPU thread.
- Node 24, Chrome, Rust and TDM-GCC 10.3 on Windows. The MSVC build tools are installed but not on PATH (see step 10).
- The Ubuntu disk image is 10.1 GB and grows with the tables.

**Steps:**

0. **The swarm's tested scripts were saved** (done 19 Dec) to a working folder that is not included in this repository. They included:
   - the full-game live bridge `g3_run\scripts\live_v3.mjs` and its run logs;
   - `g2scripts` (glibc `rand()` port, offline harness, cache model, bare-LF tests);
   - the browser probes;
   - the micro-benchmark sources;
   - the fallback nneonneo `2048.dll`.

1. **Memory stability (before any multi-day job).** A memory error in a run that holds ~27 GB for days would corrupt tables or results silently. Run an overnight memory test; `mdsched.exe` is the minimum, a dedicated stress tester is better.

2. **WSL2 memory cap (36 GB; see §6.1).** From PowerShell:
   ```powershell
   @"
   [wsl2]
   memory=36GB
   swap=8GB
   "@ | Set-Content -Encoding ascii "$env:USERPROFILE\.wslconfig"
   wsl --shutdown
   ```
   This file applies to the whole WSL2 VM, every distribution in it included.

3. **Install the compiler in Ubuntu (your one manual step).**
   ```powershell
   wsl -d Ubuntu
   ```
   then, inside Ubuntu:
   ```bash
   sudo apt update && sudo apt install -y g++ make git   # asks for your Ubuntu password; g++ 15.2, make 4.4.1
   ```

4. **Build macroxue on the Linux filesystem (not `/mnt/c`), with patch P1.**
   ```bash
   git clone https://github.com/macroxue/2048-ai ~/2048-ai && cd ~/2048-ai
   git log -1 --format=%H                      # record the commit (the research read fee3359)
   grep -n INADDR_ANY 2048.cc                  # expect exactly one line
   sed -i 's/INADDR_ANY/htonl(INADDR_LOOPBACK)/' 2048.cc
   make 2048b                                  # this target only; keep the default flags (no -march)
   ```
   Build only `2048b`: the test target may fail under GCC 15 (`array.h` uses `uint8_t` without `<cstdint>`) [G1 recommendation, U]. Keep the default compiler flags so floating-point results match the published runs.

5. **First run = a batch run that exits normally (it builds and saves the tables).** Keep this terminal open for the whole run: Ubuntu stopped by itself about 2 minutes after the last session closed [G1:N3, M], and an interrupted first run loses everything.
   ```bash
   /usr/bin/time -v ./2048b -d 3 -i 20 -s 0 2001 > first.log 2> first.time
   ```
   - Expect 25+ minutes and up to ~27 GB of memory; watch it from a second terminal with `wsl -d Ubuntu -- free -g`. Close heavy Windows apps first.
   - `-s 0` keeps every computed chunk so later processes do not recompute them; the files grow toward ~27 GB (C: has room). It changes speed, not moves.
   - Afterwards: `grep -E 'Elapsed|Maximum resident' first.time` and `ls -l tuple_moves.*`, then back up both table files: `mkdir -p /mnt/d/2048-tables && cp tuple_moves.10a tuple_moves.11b /mnt/d/2048-tables/`.

6. **Start the oracle** in the same directory (so it finds the tables), without `-I`. Keep this terminal open too.
   ```bash
   ./2048b -S 8080 -d 8
   ```
   For the M1 smoke games use `-d 3`. Restart the oracle between long sessions (every ~10 games) and watch its memory (`grep VmRSS /proc/$(pgrep 2048b)/status`), since copy-on-write and runtime table computations only ever grow it [G1:N16, N17].

7. **Smoke-test from Windows.** Each command must print the expected letter (r, l, d, u). Use 127.0.0.1, not localhost:
   ```powershell
   curl.exe -s "http://127.0.0.1:8080/move?board=1000200010002000"
   curl.exe -s "http://127.0.0.1:8080/move?board=0001000200010002"
   curl.exe -s "http://127.0.0.1:8080/move?board=1212000000000000"
   curl.exe -s "http://127.0.0.1:8080/move?board=0000000000001212"
   ```
   curl normally tolerates the bare-LF reply headers [U]; if it complains, test with a raw Node socket instead. Do not test with Node `fetch`: it rejects them [G2-15].

8. **Launch the bot's Chrome:**
   ```powershell
   & "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir=C:\bot\chrome-profile --window-size=1400,1000 --disable-features=CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding https://play2048.co/classic
   ```
   Once, by hand: click "Reject All" on the consent banner and close the "Welcome to 2048!" toast; the profile remembers both. If the bridge's WebSocket handshake is refused (HTTP 403), add `--remote-allow-origins=http://127.0.0.1:9222` [U].

9. **Run the bridge:**
   ```powershell
   node C:\bot\bridge.mjs --engine 127.0.0.1:8080 --max-mps 60
   ```

10. **Optional, M4 (Rust challenger):** `rustflags = ["-C", "target-cpu=native"]` in `.cargo/config.toml`; release profile `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`; crate rayon for the thread pool. For C++ parts tuned to this CPU, use MSVC (run its `vcvars64.bat` first): TDM-GCC 10.3 is too old to target it [perf-engineering:N31, X].

11. **Optional, M5 (GPU trainer):**
    ```powershell
    py -3.12 -m venv C:\bot\gpu-venv
    C:\bot\gpu-venv\Scripts\python -m pip install numpy "cupy-cuda12x[ctk]"
    ```
    - The `[ctk]` extra pulls the CUDA runtime and NVRTC as pip wheels, so no CUDA toolkit install is needed. This exact stack (cupy-cuda12x[ctk] 14.2.0 with cuda-toolkit 12.9.2 wheels on Python 3.12) is what the EGTB author used for a GPU experiment on Windows [G5-19, C]. CuPy 14.3.0 has Windows wheels for cp311-cp315 [gpu-nn:G27, C].
    - Why CUDA 12 and not 13: the installed driver runs CUDA 12.x programs, but it supports an older CUDA 13 release than PyPI's current NVRTC for CUDA 13, and PTX compiled by a newer NVRTC will not load [gpu-nn:G28, C]; nobody checked whether an old enough CUDA 13 wheel exists [critic, U]. If you do use CUDA 13, compile kernels straight to CUBIN for the GPU's own architecture.
    - First measure the CPU baseline: build TDL2048+ in WSL2 (`make`, BMI2 on), run a short training job such as `./2048 -n 8x6patt=320000/norm -t 1000 -a 0.1 -p 12`, and record the moves/s it reports [flags U]. It also compiles natively with TDM-GCC (compiled and linked, not run) [existing-code:N12, C].

12. **Optional, M3a (EGTB standalone pilot), only with your explicit OK to run downloaded code:**
    - Download `2048EndgameTablebase-windows-v13.7.0.7z` (41 MB) into its own new, empty folder and check its SHA-256 against the release notes.
    - Pilot: `2048EndgameTablebase.exe --ai-test --games 6 --seed 20261218 --output <new dir>`; read `summary.json` for decision sources, total steps and wall time. Also try `--workers 6 --threads-per-game 2` [G4 recommendations].
    - Never run EGTB table builds while WSL is running (`wsl --shutdown` first).

---

## 9. Validation and benchmarking protocol

**9.1 Rules model and harness tests:**
- One JavaScript rules model, shared by the bridge and the harness: 2 start tiles; a spawn only after a move that changed the board; a uniformly random empty cell; a 2 with p = 0.9, otherwise a 4.
- Over 1M random games these identities must hold exactly: tile sum = 2·N2 + 4·N4; moves = N2 + N4 − 2; the score identity [records-scores:N2, C].
- Add the four orientation tests and a test of all 65,536 possible rows (the swarm's JS port of macroxue's move table already passed this [G2-23, C]).
- The swarm's Node port of glibc's `rand()` reproduces the final tile sum and score of all 2,000 published macroxue games (seeds 2001-3000 at d6 and d8), so the harness's spawn stream matches macroxue's batch mode exactly [G2-13, G2-14, C].

**9.2 Reproducing the published numbers (M2):**
- **(a) Seed-exact check:** `./2048b -v -d 6 -i 12 2001` plays seeds 2001-2012. Compare each game's score and move count with the published `outputs/2048b.d6` (for example seed 2001: 387,208 / 14,880; seed 2002: 838,696 / 29,593; 267,432 moves in total) [G2-18, C]. An exact match is expected if the current code, flags and tables behave like the author's [U]; if it matches, the 1,000-game run below should give 690,621 exactly.
- **(b) Equivalence:** build one binary with P2-P5. On seeds 2001-2012 at d6, compare **move strings** (from `-v`), not scores, from (1) unpatched batch, (2) patched batch, (3) the patched server with 12 concurrent raw-socket clients. All three must be byte-identical. As a sanity check, the unpatched server with 12 concurrent clients should diverge. Seeds 2002, 2003 and 2009 discriminate best. Final scores are weak evidence: published d6 and d8 runs end with identical scores in 512 of 1,000 seeds [G2-19, C].
- **(c) Real-code test of per-move clearing:** a batch build that clears the cache before every move, compared with normal batch on the same 12 seeds. If identical, P4 clears per request and every live (board, move) pair can be replayed on its own [G2-21, U].
- **(d) Strength runs**, as **12 independent batch processes** (not 12 clients on one server, which is not thread-safe [critic]): the table files are shared through the page cache; total memory is estimated at ~26 GB [G1:N18, U]; sum each process's `RssAnon` and read `free -m` to confirm.
  - Depth 6, seeds 2001-3000: 1,000 × 125 s = 34.7 CPU-hours at Xeon speed, so about 2.5-6 h here depending on this CPU's per-core speed (1-2.5×) [U].
  - Depth 8, 200 games: 200 × 1,453 s = 80.7 CPU-hours at Xeon speed, so about 5.5-13.5 h here (13.5 h if one of this PC's cores is only as fast as the Xeon's, on 6 cores' worth of throughput) [U; X: the draft's 6-12 h was optimistic].
  - (a)-(c) together take under an hour: 267,432 moves per configuration at a few ms each, spread over 12 processes.
- A faster CPU changes only the time per game, never the strength at a fixed depth.

**9.3 What to report:**
- Mean ± 1.96·sd/√n with sd ≈ 196-229k [derived from Logan and EGTB CIs], plus the median and the maximum.
- Wilson 95% intervals for the 2048, 4096, ..., 65536 rates; moves per game; ms per move at p50, p95, p99 and max; runtime table computations per game.
- Precision at 1,000 games (re-checked): mean ±12-14k; 32768 at 80%: ±2.5 points; 65536 at 3.5%: Wilson interval about 2.5-4.8%.

**9.4 M2 acceptance criteria:**
- Seed-exact check: 12 of 12 identical. If not, document the differences and rely on the statistical criteria below.
- Equivalence (b): byte-identical move strings.
- Depth 6 mean within ±17k of 690,621 (the two-sample margin, 1.41 × 12.1k), and the 32768 rate within ±3.6 points of 78.0% (1.96 × √(2 × 0.78 × 0.22 / 1,000)).
- No game ends below 2048 across all 1,200 benchmark games (bounds the failure rate at 0.25% or less).
- Live replay: with per-request clearing (P4, if (c) passes), every logged live (board, move) pair reproduces from a fresh cache. Otherwise, whole logged games replay in order from an empty cache and must match move for move. (The draft's "every pair reproduces offline" did not hold for the unpatched server [X].)

**9.5 A/B tests between engines or settings:**
- Paired seeds: both arms see the same spawn sequence where the boards allow.
- Games per arm, at α = 0.05 two-sided and power 0.8 (re-checked):

  | Difference to detect | Games per arm |
  |---|---|
  | 5 points in the 32768 rate (78% vs 73%) | ~1,200 |
  | 20k in the mean | ~1,800 |
  | 65536 rate of 3.5% vs 5% | ~2,800-3,000 |
  | 32768 rate of 80.0% vs 80.5% | ~99,000 (not feasible) [G4:N16] |

- Stop early with SPRT.
- For 65536, use the two-part estimate: P(reach a 32768+16384 board) from full games, × P(65536 from that board) from about 10 continuations of each saved checkpoint with fresh spawn seeds; bootstrap over checkpoints for the confidence interval.

**9.6 Live runs:**

| Stage | Setup | Pass criteria |
|---|---|---|
| Smoke (M1) | 3 games at `-d 3`, 60 moves/s cap, about 5-6 min each (a d3 game is ~19k moves) | Each game passes the "You Win" dialog; at least one game over and restart handled; zero integrity mismatches and zero stalls. Published d3 reaches 8192 in 93.7% of games, but three games say little about strength |
| Soak (M2) | 20 games at `-d 8`, about 3.5-7 h at 20-40 moves/s [U] | Zero desyncs, identity mismatches, stalls and renderer errors. 20/20 reach 2048. About 16/20 reach 32768 (only a sanity check: ±18 points at n = 20) |
| Records | One CSV row per game | Engine, depth, commit, score, top tile, moves, minutes, anomalies |

---

## 10. Milestones

| # | Milestone | Build time | Compute time | Exit criterion |
|---|---|---|---|---|
| M0 | Prerequisites (the swarm scripts were saved to a working folder, not included in this repository): memory test, `.wslconfig` (36 GB), `sudo apt install g++ make git`, Chrome bot profile (consent rejected, toast closed) | 0.5 day | overnight (memory test) | Memory test clean; `wsl -d Ubuntu -- g++ --version` works |
| **M1** | **Working bot in the browser:** macroxue built with P1; first batch run saved the tables; server up; `bridge.mjs` with legality, afterstate and identity checks, win and game-over handling | 1-2 days | 30-60 min first run [U] | The three smoke games in §9.6 pass. Beats 2048; at `-d 3`, 16384 in ~81% of games (published) |
| M2 | **Validate and harden:** patches P2-P5, seed-exact and equivalence tests, d6 1,000 and d8 200 benchmarks, 20-game live soak at d8, escalation ladder, clone adapter | 2-4 days | <1 h + 2.5-6 h + 5.5-13.5 h + 3.5-7 h [U] | §9.4 passed |
| M3a | (optional) **EGTB standalone pilot**, only with your OK to run the downloaded program: 6-game pilot, then up to 24; a WebSocket proxy on :8081 if worth it | 1 day | 3-8 h, then 12-30 h [U] | Measured moves/s and decision sources. Strength cannot be separated from macroxue's at this sample size, so keep macroxue unless EGTB is clearly faster or easier to run |
| M3b | (not now) **EGTB full tables** | — | est. 7-9 weeks of CPU [U] | Needs ≥10 TB of storage and probably 128 GB of RAM per the author [G5-2]. A cheap probe before any purchase: build free10-512 (about 70 min on a 9950X, so roughly 3 h here [G5-9, U]) and read its logs for real bytes, RAM and time |
| M4 | (optional) Own MIT Rust engine with Logan v2 weights, then router A/B | 2-4 weeks | 1-2 days of benchmarks | Reproduces Logan v2 within the CI; the router ships only if it wins |
| M5 | (optional) GPU trainer: one-day gate including the CPU baseline, then training | 1 day + 2-3 days of code | 3-5 days of training | Gate in §6.2 passed and the new network wins at 1-ply and 3-ply |
| M6 | Record runs: d8 overnight sessions | — | ongoing | Logged games; self-tests re-run after 1 January 2027 |

**Calendar:**
- A working bot that beats 2048 every game and usually makes 16384: about 2 days (after the `apt install`).
- **Your goal, a five-digit tile in ~99% of games:** the same bot with the server at `-d 8` (published 98.7%). M2 confirms it on this PC within about a week.
- A validated ~700k-class bot: about 1 week.
- SOTA-class (EGTB full tables): not feasible on this hardware; it needs ≥10 TB of storage, likely 128 GB of RAM, and about 2 months of CPU time.

---

## 11. Risks, assumptions and open questions

### Risks

| Risk | Mitigation |
|---|---|
| R1: The strength numbers are self-reported on other hardware; EGTB's 1,500-game pool mixes four AI variants | Reproduce in M2 (seed-exact, then statistical) before quoting results as this bot's |
| R2: EGTB's SOTA tables need 10 TB+ and 128 GB+ RAM [G5-2]; this PC has 64 GB of RAM and a small fraction of that disk space | M3b deferred. Probe with free10-512 before buying anything |
| R3: A memory error over a long run could corrupt tables or results silently | Overnight memory test; checksum the table backups |
| R4: macroxue's server is not thread-safe and not deterministic as shipped [G2] | One connection, one request in flight (M1); patches P2-P5 and the equivalence test (M2); benchmarks in batch mode |
| R5: Table loss: tables are saved only at a normal exit, never in server mode, never overwritten [G1:N12] | First run in batch mode with the terminal kept open; back up both files; never let the server be the first run |
| R6: Server memory grows (copy-on-write and runtime computations) [G1:N16, N17] | Restart the oracle between sessions; monitor VmRSS |
| R7: WSL shuts Ubuntu down when no session is attached [G1:N3] | Keep the server's terminal open. Whether a detached `nohup` process keeps the distro alive is untested [U] |
| R8: This PC's CPU under WSL2 (with VBS/HVCI nested paging) may run at a different speed than the Xeon [U] | Affects time only, not strength at a fixed depth |
| R9: play2048.co redeploy, likely in early January (/plus ends 31 Dec) | Store found by its methods; loud self-tests; re-run after 1 Jan; classic.play2048.co adapter as fallback |
| R10: Tiles of 32768 and up have not been seen live; the live test reached 16384 [G3] | State comes from the store, so rendering does not matter for play; the M2 soak will reach 32768 |
| R11: Ads cause layout runaway on the win and game-over screens; stray clicks can leave the site [G3:N7, N8] | Guarded clicks only; store-handler fallbacks; route check in the stall ladder; optional ad blocking (your call) |
| R12: Window occlusion hides the page despite the documented flags [G3:N21] | `--disable-features=CalculateNativeWinOcclusion` (one trial); log visibility; keys keep working regardless |
| R13: macroxue and EGTB are GPL-3.0 [search:V1, C] | Fine for private use; build M4 (MIT) before sharing the bot |
| R14: Parallel search in the challenger loses strength [C] | Determinism test; parallel vs serial A/B at equal time |
| R15: CUDA version mismatch | `cupy-cuda12x[ctk]`, or CUBIN for the GPU's own architecture |
| R16: Server-side score validation on play2048.co: none seen, but not every lazy chunk was read [U] | Play only through real input |
| R17: The swarm's tested scripts lived in a scratchpad that can be cleared | Done 19 Dec: copied to a working folder (not included in this repository) |

### Assumptions (each is a check item)

- A thread of this PC's CPU is 1-2.5× a 2.3 GHz Xeon thread for this workload.
- The first table build fits in the 36 GB VM cap with your usual apps closed.
- 12 batch processes fit in about 26 GB.
- Per-move cache clearing gives batch-identical moves (model result).
- A local build reproduces the published games seed for seed.
- Logan's tuple layout matches Matsuzaki's.
- CPU training takes 3-5 days; the GPU trainer runs at 8-26M moves/s.
- EGTB standalone runs at 2-5 moves/s per game.

### Where the designs and the research disagreed, and how it was resolved

| Question | Positions | Resolution |
|---|---|---|
| WSL memory cap | designs 36 / 40 / 48 GB; G1 ≤36 GB (host measured at ~21 GB); G2 ≥48 GB | **36 GB** (§6.1) |
| Benchmark setup | draft: 12 clients on one server; critic and G2: server not thread-safe | **12 independent batch processes**; the server only for equivalence and latency tests |
| Win-dialog handling | draft: click or Enter | **Focus, then trusted Enter; `continueAfterWin()` as the logged fallback.** Enter alone failed 3 of 3 [G3] |
| M3a design | draft: 300-game SPRT plus small on-disk tables | **Speed pilot only;** small tables dropped; 32768 rates cannot be separated [G4] |
| M3b storage | draft: 2-4 TB NVMe | **≥10 TB** per the author [G5] |
| EGTB and AVX-512 | draft: uses AVX-512 | **The release build is AVX2** [G4:N2] |
| GPU Python stack | draft: cupy-cuda13x with an NVRTC no newer than the driver | **cupy-cuda12x[ctk]** [critic, G5-19] |
| Bridge language | Python / Rust / Node | **Node 24.** Raw CDP from Node 24 measured on this PC, including a full live game |
| Live depth | d6 / d8 | **d8.** +21k average (2.2-2.4 standard errors); the +2.5-point 32768 gain is within noise. Speed is not the limit |
| Converting Logan weights to 16-value tables | max-strength: yes | **Not until the engine gate passes** |
| Parallelising macroxue | existing-code: yes; gpu-ram-first: no | **No.** +3.1% at most from more depth; parallel risk [C] |
| n-tuple vs macroxue at depth 4 | pragmatic: "below" | **Equal within noise:** 625,377 vs 625,898 and 72% vs 70.7%, at different ply counts |
| CPU training time | 78 h / 3.7-6.7 days / 3-5 days | **Unresolved;** plan for 3-5 days, re-measure in the first hour |
| GPU trainer speed | 10-26M / 8-16M / 10-18M moves/s | **Unresolved;** the one-day gate decides |

### Open questions

1. How long does the first table build take here, what is its peak memory, and how big are the saved tables?
2. How fast is macroxue d8 per move on this PC (p50/p95/p99/max), and how many runtime table computations happen per game with `-s 0`?
3. Does a local build reproduce the published games seed for seed?
4. Does clearing the cache before every move really give batch-identical moves on the real binary?
5. Does a detached `2048b` keep the Ubuntu distro alive with no terminal attached?
6. How fast is EGTB standalone here, and how strong (32768 and 65536 rates)?
7. At what move rate does the renderer fail in headful Chrome on this PC's GPU? (Only ≤60 moves/s was tested headful.)
8. Does the occlusion flag hold up beyond one trial? What causes the ads layout runaway?
9. How fast does the GPU trainer run, and how fast does TDL2048+ train on this CPU?
10. How big are EGTB's four SOTA tables, and can free12 be built in 64 GB of RAM?

---

## 12. Rejected alternatives and why

| Alternative | Why rejected |
|---|---|
| max-strength's full plan as the starting point | Its target needs storage and RAM this PC lacks (10 TB+, 128 GB+), months of CPU, and a deterministic parallel Rust engine before any result. Kept as M3b and M4 |
| A pure n-tuple engine as the production engine | 589-625k average and about 0.02% at 65536, against 712k and 3.5% for macroxue [C] |
| GPU tree search, GPU leaf batching, neural evaluators, MuZero, PPO, DQN, CNN distillation | Weaker or slower; see §6.2 [C] |
| GPU-built EGTB tables | No released backend; needs more than 8 GB of VRAM; cannot build the needed table types [G5] |
| Downloading EGTB tables, or the online table service | Nothing downloadable; the service is login-only and token-metered (about one free12 lookup per week) [G5-13 to G5-15] |
| EGTB small on-disk tables (L3_512, 442_512, t_512) | ~2-2.5 GB each of new disk, no published benefit [G4] |
| 12 clients on one macroxue server for benchmarks | Not thread-safe; cache shared across games [G2] |
| macroxue's `-I` server flag | Different evaluation from the published benchmarks [G2-11] |
| WebGPU or WASM solver inside the page | WGSL has no u64; the page is not cross-origin isolated, so ziap's threaded WASM will not run there [existing-code:V3, C]; EGTB's web AI is single-threaded and limited; WASM runs 45-55% slower than native and is capped at 4 GB [browser:N24, C] |
| nneonneo engine for record runs | 36% at 32768 and cannot represent 65536 [C]. Kept as the proven fallback engine and as browser prior art |
| qpwoeirut solver (examined from a local copy) | 201,641 average and never reaches 32768 [X] |
| C# Project2048 (ovolve) | Alpha-beta minimax, about 90% success at 2048 [records-scores:N24, C]; treats spawns as an adversary, the wrong model |
| aszczepanski / Jaśkowski | The best weights return 404 [C] |
| MCTS | No better than expectimax for the same node count [C] |
| Bare Enter on the win screen, or clicks at stored coordinates | Measured failures: Enter alone failed 3 of 3; stray clicks opened the confirm modal or navigated to an ad [G3] |
| Quoting EGTB `--ai-test` 65536 rates as browser rates | The test harness creates 65536 virtually [G4:N15] |
| Tampermonkey userscript or MV3 extension as the primary path | Needs a localhost permission prompt or native-messaging setup, for no gain over CDP. Kept as fallbacks |
| Screen-capture reading | 15-70× slower than the state hooks and fragile against ads and overlays. Last resort only |
| Playwright | Works, but not needed: raw CDP from Node covers everything |
| Logan v3 hybrid as the late game | 1.5% at 65536, below macroxue's 3.5% [X] |
| Transposition tables larger than 4 GiB; large pages by default | Measured slower here, or unproven [X] |

---

## Appendix A: Verified claims ledger

| Claim | Status | Source |
|---|---|---|
| macroxue 2048b d8: 711,769 average, 98.7% 16384, 80.5% 32768, 3.5% 65536, 8192 in 99.7%; 1,000 games; Xeon 2.3 GHz; 17 moves/s; 1,453 s per game | confirmed (self-reported) | https://raw.githubusercontent.com/macroxue/2048-ai/master/README.md |
| macroxue d6 690,621 / 78.0% / 3.3%; d5 660,650 / 74.8%; d4 625,898 / 70.7% / 3.2%; d3 493,058 / 52.5% / 1.3% | confirmed (self-reported) | same |
| macroxue 2019 small tables, d8: 647,347 / 72.1% / 2.8% | confirmed (self-reported) | same |
| Big tables: 27 GB free RAM, 18 GB disk, 25+ min first build; small tables 5 GB and 3 GB, 4-8 min | confirmed (self-reported) | same |
| Published per-game logs: d8 moves p50 27,827, max 52,093, 11.2-20.8 moves/s per game, slowest 2,611 s; d6 p50 26,122 | confirmed | https://raw.githubusercontent.com/macroxue/2048-ai/master/outputs/2048b.d8 ; .../outputs/2048b.d6 |
| `-d N` gives N+1 move layers and min_prob 2^-(N+4); `-d` honoured with `-S`; default depth 7; search single-threaded, no rand(), no clock | confirmed (source) | https://raw.githubusercontent.com/macroxue/2048-ai/master/node.h ; .../2048.cc |
| Server: GET /move?board= with u/l/r/d/g; ranks 0-9 then A-G; binds INADDR_ANY; one thread per connection; persistent connection; one read() per request; bare-LF headers | confirmed (source) | https://raw.githubusercontent.com/macroxue/2048-ai/master/2048.cc |
| Node 24 http.get and fetch reject the bare-LF reply; a raw socket works | confirmed (tested against a mock) | G2-15, lf_test.mjs (a swarm working script, not included in this repository) |
| `-I` switches the evaluation to an orientation-symmetric heuristic; published numbers use the batch heuristic | confirmed (source) | 2048.cc, node.h; G2-11 |
| Node::cache is one static 64 MiB table shared by all threads, cleared only before batch games; hits depend on cache history | confirmed (source) | https://raw.githubusercontent.com/macroxue/2048-ai/master/cache.h ; node.h; G2-2, G2-3 |
| The unpatched server diverges from batch play (11-12 of 12 games in a model) | unverified (model) | G2-20, G2-22 |
| Per-move cache clearing gives the same moves as a per-game cache | unverified (model, 0 of 12 diverged) | G2-21 |
| Table chunk pointer published before fill: the only path to a wrong move, needs concurrency | confirmed (source); frequency unverified | https://raw.githubusercontent.com/macroxue/2048-ai/master/array.h ; G2-5, G2-6 |
| A `thread_local Cache` object would abort the server (static TLS exceeds the thread stack) | unverified (derived from glibc source) | G2-8 |
| Tables built lazily; saved only at normal exit with O_EXCL; server never saves; chunks <10% valid dropped unless `-s 0` | confirmed (source) | https://raw.githubusercontent.com/macroxue/2048-ai/master/tuple.h ; array.h; G1:N11-N13 |
| Per-process baseline 432 MiB; COW at most ~8 KiB per move | confirmed (source arithmetic) | array.h, cache.h, tuple.h; G1:N14, N16 |
| 12 batch processes need ~26 GB or less | unverified (estimate) | G1:N18 |
| glibc rand() port reproduces all 2,000 published games' final score and tile sum | confirmed (local harness) | G2-13, G2-14 |
| macroxue does not build natively on Windows (netinet/in.h, sys/mman.h): needs WSL2 | confirmed (tested) | existing-code:N2 |
| WSL Ubuntu has no g++/make; Ubuntu is not the default distro; no .wslconfig; VM 31.2 GiB + 8 GiB swap | confirmed (measured) | G1:N1-N3, G2-25 |
| A 127.0.0.1-bound WSL server answers from Windows at 127.0.0.1 and localhost, not [::1]; p50 2.27 ms, p99 3.29 ms | confirmed (measured) | G1:N5, N6 |
| Windows plus apps used ~21 GB with WSL stopped (63.7 GB visible) | confirmed (measured once) | G1:N4 |
| This PC's CPU is 1.5-2.5× the 2.3 GHz Xeon for macroxue (25-45 moves/s at d8) | unverified (estimate) | G1:N28 |
| EGTB full tables: 772,353 average, 99.9% / 86.1% / 8.4% over 1,200 games, median 819,808, 11 moves/s, hardware not stated | confirmed (self-reported) | https://raw.githubusercontent.com/game-difficulty/2048EndgameTablebase/main/README.md ; June 2025 README at commit ef33b007 |
| EGTB 1,500-game pooled report: 785,398; 87.67% 32768 (CI 85.91-89.24); 8.93% 65536 (CI 7.59-10.48); median game 29,066 moves; pools 4 AI variants | confirmed (self-reported) | https://raw.githubusercontent.com/game-difficulty/2048EndgameTablebase/main/docs_and_configs/help/help.md ; https://live.2048tables.online/assets/ai-classic-1500-20261014-CXfIuZdu.js |
| EGTB SOTA table set needs "10TB+ space and 128GB+ RAM"; no per-table sizes published | confirmed | README at commit ef33b007; help.md (G5-1, G5-2) |
| Unpruned sizes ~400 / 40 / 35 / 10 TB for the four SOTA tables; 7-9 weeks of this PC's CPU for the set | unverified (extrapolation) | G5-7, G5-26, G5-27 |
| free12w-2048 ~15 days and free12-4096 ~24 days on a 9950X with 128 GB | confirmed (self-reported) | help.md versions (G5-3, G5-4) |
| No EGTB tables are downloadable; the online service is token-metered | confirmed | https://api.github.com/repos/game-difficulty/2048EndgameTablebase/releases ; https://2048tables.online/api/quota/rules |
| No EGTB CUDA backend in any release; the experiment showed 2.56× on a 4080 SUPER for free10-512 and needed more than 8 GB | confirmed | experiments/bc_gpu at commit b0066ae1 (G5-16 to G5-22) |
| EGTB v13.7.0 release has no tablebases; standalone uses three distilled L3 tables in ai_core.pyd | confirmed (archive listing and source) | G4:N1-N3 |
| EGTB release ai_core is built for x86-64-v3 (AVX2), not AVX-512 | corrected | native_core/CMakeLists.txt; G4:N2 |
| EGTB standalone "~80% at 32768" has no game count, hardware or build stated | corrected | EGTB README; G4:N12 |
| EGTB standalone runs at 2-5 moves/s per game | unverified (estimate) | G4:N20 |
| EGTB `--backend-server-child` WebSocket oracle (SET_BOARD, AI_STEP → DO_AI_MOVE_CMD); binds 0.0.0.0 | unverified (source read, not run) | backend_server.py, backend/handlers/game.py; G4:N23 |
| `perform_iterative_search` is JavaScript in worker.js, not a WASM export | corrected | https://raw.githubusercontent.com/game-difficulty/2048EndgameTablebase/HEAD/docs/worker.js ; G4:N24 |
| EGTB `--ai-test` creates 65536 virtually | confirmed (source) | backend/ai_batch.py; G4:N15 |
| EGTB time control; the 65,380-65,500 band is dead code | corrected | https://raw.githubusercontent.com/game-difficulty/2048EndgameTablebase/main/engine_core/AIPlayer.py |
| EGTB search: buckets, 4-spawn cap formula, depth caps, parallel tasks at depth 5+ | corrected | https://raw.githubusercontent.com/game-difficulty/2048EndgameTablebase/main/native_core/src/AIPlayer.cpp |
| Guei 2-stage 8x6 OTD+TC: 1-ply 412,785; 3-ply 563,316 / 57.9%; 6-ply 625,377 ± 40,936 / 72 ± 12% (100 games); 65536 about 0.02% at 3-ply | confirmed | https://arxiv.org/pdf/2111.11090 ; https://arxiv.org/pdf/2212.11087 |
| Training: 200M episodes, 66 h on a Xeon E5-2698 v4; OI 5,000 per weight, α 0.1 for 90% then TC for 10%; stage 2 from 16384 boards | confirmed | same; https://raw.githubusercontent.com/moporgic/TDL2048/main/README.md |
| ε = 0.01 exploration gives 0% at 32768 | confirmed | arXiv 2212.11087, Table 42 |
| Tile-downgrading only at the root; best thresholds 32768 to 32768+8192 | corrected | arXiv 2212.11087 |
| Logan v2: 589,335 ± 12,170 / 97.6% / 62.5% (Guei 4-ply); 565,703 / 58.6% at Guei 3-ply; MIT; 2 × 335 MB xz | confirmed | https://raw.githubusercontent.com/LoganBradley787/2048-rl/main/README.md ; https://github.com/LoganBradley787/2048-rl/releases/tag/v2.0 |
| Logan v3: 574,188 / 57.8% / 1.5% over 20,000 games, 42 GB tables; about 4% of 32768+16384 boards reach 65536 | corrected / confirmed | Logan README |
| Jaśkowski: 100 ms 589,355 / 65%; 1 s 609,104 / 70%; weights return 404 | confirmed / corrected | https://arxiv.org/pdf/1604.05085 ; https://raw.githubusercontent.com/aszczepanski/2048/master/README.md |
| MCTS with an n-tuple evaluation: about 555k at 4,400 simulations | confirmed | arXiv 2212.11087 |
| Stochastic MuZero about 510k (about 8 V100-days); CNN 406,927 at 3-ply after 240 h on an RTX 2080 Ti | confirmed | https://web.archive.org/web/2022id_/https://openreview.net/pdf?id=X6D9bAHhBQ1 ; https://www.jstage.jst.go.jp/article/ipsjjip/29/0/29_336/_pdf |
| GPU n-tuple training: 62M moves/s on an A100 (self-reported); no licence; no measurement on a GPU like this PC's | confirmed | https://raw.githubusercontent.com/Duck-luv-pie/2048/main/README.md |
| GPU trainer speed on this PC's GPU: 8-26M moves/s | unverified (estimate) | gpu-nn:G8 |
| The installed driver supports an older CUDA 13 than PyPI's current NVRTC; PTX from a newer NVRTC will not load | confirmed | https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html |
| cupy-cuda12x[ctk] with CUDA 12.9 pip wheels works on Windows with no toolkit installed | confirmed (used by the EGTB author) | experiments/bc_gpu/requirements.txt at commit b0066ae1 (G5-19) |
| CuPy 14.3.0 has Windows wheels for cp311-cp315 | confirmed | https://pypi.org/pypi/cupy-cuda12x/json |
| TDL2048+ compiles and links with TDM-GCC 10.3 (not run) | confirmed | existing-code:N12 |
| play2048.co: canvas rendering, capture-phase keydown on e.code, no isTrusted or webdriver checks | confirmed | https://play2048.co/assets/index-CvgSUfEN.js |
| CDP Input.dispatchKeyEvent gives isTrusted = true and moves the board | confirmed (tested live) | browser:N3 |
| Store export and import() returning the page's instance | confirmed (live) | browser:N8 |
| The classic page keeps the game in localStorage in an obfuscated form; the bot does not read it | confirmed (live) | browser:N7 |
| Spawn rule 90/10, uniform empty cell; 2 start tiles; one GameWon per game at the first 2048 | confirmed | MessageBroker bundle; G3:N22 |
| Full live game through the bridge: 14,947 moves, 387,460, 16384 at move 7,496, 0 dropped moves, 0 integrity errors, 15.1 moves/s | confirmed (measured) | G3:N1, N2 |
| Headful key-to-state p50 0.67 ms, p99 1.31 ms; headless renderer fails near 890 moves/s | confirmed (measured) / corrected | G3:N3; browser:V3 |
| Keep Going is never focused; Enter alone fails; focus() plus trusted Enter works; continueAfterWin() always works | confirmed (measured live) | G3:N4, N5, N9 |
| Reload restores the exact game 5 of 5 in 0.17-0.36 s | confirmed (measured live) | G3:N17, N18 |
| Modal lock silently drops moves; 9 modals; none opens on /classic without user action; detect via aria-modal | confirmed | index-CvgSUfEN.js; G3:N10, N11, N13 |
| Welcome toast takes focus on every load; its action navigates to /tutorial | confirmed (measured live) | G3:N15 |
| Ads layout runaway on win and game-over screens (3 of 5 ads-on runs); stray clicks left the site | confirmed (observed); cause unknown | G3:N7, N8 |
| Page hidden under occlusion despite the documented flag; CalculateNativeWinOcclusion fix | confirmed (observed) / unverified (fix, one trial) | G3:N21 |
| N/R new-game shortcut depends on window width; no confirm at game over | corrected | browser:V1; G3:N11 |
| Chrome 136+ needs a non-default --user-data-dir for remote debugging | confirmed | https://developer.chrome.com/blog/remote-debugging-port |
| Local Network Access prompt for page-to-localhost calls (Chrome 142+) | confirmed | https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access |
| Cheat hooks (_import, _action, forced seed, _rng) exist and must not be used | confirmed | browser:V4 |
| Score = Σ v(log2 v − 1) − 4·N4; score at first 2^n ≈ (n − 1.18)·2^n | confirmed | https://raw.githubusercontent.com/gabrielecirulli/2048/master/js/game_manager.js ; records-scores:N3 |
| Maximum score 3,932,100, not 3,932,156 | corrected | https://en.wikipedia.org/w/index.php?title=Talk:2048_(video_game)&action=raw |
| An explicit strategy wins with probability at least 0.99969 | confirmed | https://arxiv.org/pdf/2303.07266 |
| A 16 GiB TT is 34-42% slower than 4 GiB at 12 threads (measured here) | corrected | perf-engineering:N14 |
| Latency 86 ns at 512 MiB, 102-110 ns at 4 GiB; the claimed 12 MiB jump is refuted and not used | corrected (original claim refuted) | perf-engineering:V1, N6 |
| Software prefetch is slower here | confirmed | perf-engineering:N10 |
| A parallel split cost score in twenty48 (24 seeds) | confirmed | https://raw.githubusercontent.com/AnasImloul/twenty48/main/README.md |
| A local macroxue build reproduces the published games seed for seed | unverified | G2 open questions |

## Appendix B: Sources

**Engines and results**
- https://github.com/macroxue/2048-ai (README, 2048.cc, node.h, cache.h, array.h, tuple.h, tuple_move.h, board.cc, makefile, outputs/2048b.d3 to .d8, analysis/README.md; commit fee3359d06cda82cb20a36ce312b06209ca1baad); issues #1, #4, #6 via https://api.github.com/repos/macroxue/2048-ai/issues/
- https://macroxue.github.io/2048-clone/js/game_manager.js
- https://github.com/game-difficulty/2048EndgameTablebase (README at HEAD and at commit ef33b007, help.md, AIPlayer.cpp/.h, AIPlayer.py, egtb_query.cpp, bindings_ai.cpp, bindings_wasm.cpp, backend/ai_batch.py, ai_decision.py, backend_server.py, backend/app.py, handlers/game.py, session.py, BookBuilder.py, patterns_config.json, docs_and_configs/*, experiments/bc_gpu at commit b0066ae105cdae4c81158817be0df4d9c222bd51), releases v13.7.0, https://game-difficulty.github.io/2048EndgameTablebase/ (main.js, worker.js, ai_core.js), https://live.2048tables.online/assets/ai-classic-1500-20261014-CXfIuZdu.js, https://tables.2048tables.online/api/tablebases, https://2048tables.online/api/quota/rules
- https://github.com/LoganBradley787/2048-rl (README, releases v2.0, v3.1)
- https://github.com/moporgic/TDL2048 (README, 2048.cpp, board.h); https://huggingface.co/moporgic/TDL2048 ; https://moporgic.info/2048/model/
- https://github.com/Duck-luv-pie/2048 (README, src/train_gpu.cu)
- https://github.com/nneonneo/2048-ai ; https://api.stackexchange.com/2.3/answers/22498940?site=stackoverflow&filter=withbody
- https://github.com/ziap/2048-ai ; https://github.com/ziap/2048-tdl
- https://github.com/aszczepanski/2048 ; https://github.com/AnasImloul/twenty48 ; https://github.com/umqadir/rl-2048 ; https://github.com/tjwei/2048-NN
- https://github.com/qpwoeirut/2048-solver (README.md, results-stage3.csv), read from a local copy that is not included in this repository

**Papers**
- Guei, Chen, Wu, Optimistic TD for 2048: https://arxiv.org/pdf/2111.11090 ; Guei dissertation: https://arxiv.org/pdf/2212.11087
- Jaśkowski, Mastering 2048: https://arxiv.org/pdf/1604.05085
- Yeh et al., Multi-stage TD: https://arxiv.org/pdf/1606.07374
- Szubert & Jaśkowski 2014: https://mszubert.github.io/papers/Szubert_2014_CIG.pdf
- Matsuzaki 2021 (CNN): https://www.jstage.jst.go.jp/article/ipsjjip/29/0/29_336/_pdf ; Kondo & Matsuzaki 2019: https://www.jstage.jst.go.jp/article/ipsjjip/27/0/27_340/_pdf
- Stochastic MuZero (ICLR 2022): https://web.archive.org/web/2022id_/https://openreview.net/pdf?id=X6D9bAHhBQ1 ; LightZero: https://arxiv.org/pdf/2310.08348
- Slizkov 2023: https://arxiv.org/pdf/2303.07266 ; Kaneko & Yamashita 2025: https://arxiv.org/pdf/2510.04580

**Browser and site**
- https://play2048.co/ ; https://play2048.co/assets/index-CvgSUfEN.js ; https://play2048.co/assets/MessageBroker-DwaY7a7j.js ; https://play2048.co/assets/DebugPane-BmXhqvMz.js ; https://classic.play2048.co/
- https://raw.githubusercontent.com/gabrielecirulli/2048/master/js/game_manager.js
- https://developer.chrome.com/blog/remote-debugging-port ; https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access ; https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging ; https://www.tampermonkey.net/documentation.php

**Hardware, toolchain and platform**
- https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html
- https://uops.info/html-instr/PEXT_R64_R64_R64.html ; https://www.uops.info/html-instr/VPGATHERDD_ZMM_K_VSIB_ZMM.html ; https://old.chipsandcheese.com/2022/11/08/amds-zen-4-part-2-memory-subsystem-and-conclusion/
- https://learn.microsoft.com/en-us/windows/wsl/wsl-config ; https://learn.microsoft.com/en-us/windows/wsl/networking ; https://learn.microsoft.com/en-us/windows/win32/memory/large-page-support
- https://raw.githubusercontent.com/bminor/glibc/master/nptl/allocatestack.c ; https://raw.githubusercontent.com/bminor/glibc/master/stdlib/random_r.c
- https://pypi.org/pypi/cupy-cuda12x/json ; https://pypi.org/pypi/nvidia-cuda-nvrtc/json ; https://docs.jax.dev/en/latest/installation.html ; https://gcc.gnu.org/gcc-13/changes.html
- https://www.cpubenchmark.net/ (comparison of the 9950X with this PC's CPU, snippet only)

**Local measurements and scripts (18 Dec 2026)**
- nvidia-smi (GPU memory in use); `wsl -l -v`, `wsl --status`, `/proc/meminfo` inside Ubuntu (WSL setup); Win32_OperatingSystem (free RAM).
- Swarm scripts, written in a temporary scratch folder and to be copied out in M0 (since copied to a working folder that is not included in this repository): g2scripts (glibc_rand.mjs, harness.mjs, check_rand.mjs, sim_shared_cache.mjs, lf_test.mjs, lf_test2.mjs); g3_run (scripts\live_v3.mjs, scripts\visprobe.mjs, out_* logs); bench and fc_bench (micro-benchmarks).
