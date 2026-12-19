// Makes the engine's build sources: copies the pristine upstream files (engine/upstream, macroxue/2048-ai
// at commit fee3359) to engine/build/src and applies every change this project makes to them.
//
//   node engine/patch-engine.mjs [--out DIR]          default DIR: engine/build/src
//
// Every edit is an exact string replacement that must match exactly once (or the stated number of
// times), so an upstream change can never be patched silently in the wrong place: the script stops
// with an error and writes nothing. engine/build.mjs runs this before it compiles.
// The changes are listed with their dates in engine/NOTICE.md (GPL-3.0 section 5a).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const UPSTREAM_DIR = path.join(HERE, 'upstream');
export const DEFAULT_OUT = path.join(HERE, 'build', 'src');

// The files the 2048b target compiles (2048.cc, board.cc and every header they include),
// with the SHA-256 of the pristine upstream file (LF line endings).
const SOURCES = {
  '2048.cc': 'c23d18cdcb460a40027a77cfdd7ce060ffc31f4662bc7ea96d41b6f60e510dfb',
  'board.cc': 'e374801db3a09627a92ca674ab9761c419bc9ae2ff83e18a3c92c53b1da41a95',
  'board.h': '7d1536f4f82b8a7b8160bb75fb27b86452799fcd7fcada8614f222bd06e13570',
  'node.h': 'e161b86a010dec43d6289d5a0b02deb659e5cd93e6e3abce452c8fc3ad708b3e',
  'cache.h': '7581c9fe85c2519865adf3565ce2158dad88a0e0b676d3adc18adaa77dce3ac3',
  'plan.h': '7bdd1a3173fce956c646615f19717d361b7d36b8d7ac5521143ac03236fecfd6',
  'compact_map.h': '0d968d3669a312dd42d0ebc66be59af45b8c2e83d2563662077589add800f62a',
  'tuple.h': 'e083a3b1afd4297f1687c6d98d605d18b98140d91e4cf1473b28d30464cda557',
  'tuple_move.h': '3cdb34441d2e63f6aee0eeb2798b32039a4d8effeb690ef2811e7070feda9271',
  'array.h': 'ebf7952702970e5d179173f76848bd17281f378edf1ccc81a8afb2af3c18b38d',
};

// C++ snippets are written with String.raw, so "\n" inside C strings stays a backslash and an n.
const c = String.raw;

// Applied in this order. `count` is how many times `old` must occur (default 1).
export const PATCHES = [
  {
    id: 'P1', file: '2048.cc',
    why: 'The server listens on 127.0.0.1 only, so it is never reachable from the network.',
    edits: [{
      old: c`  address.sin_addr.s_addr = INADDR_ANY;
`,
      new: c`  address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);  // bot2048 P1: loopback only
`,
    }],
  },
  {
    id: 'P3', file: '2048.cc',
    why: 'One global mutex around all engine work in server mode, so two requests never race on the shared search cache or the lazily built tables.',
    edits: [
      { old: c`#include <thread>
`, new: c`#include <mutex>
#include <thread>
` },
      { old: c`std::unique_ptr<Tuple10> tuple10;
`, new: c`std::mutex engine_mutex;  // bot2048 P3: one request at a time uses the search cache and tables
std::unique_ptr<Tuple10> tuple10;
` },
      { old: c`    Node n(layout);
    if (post) {
`, new: c`    std::lock_guard<std::mutex> lock(engine_mutex);  // bot2048 P3
    Node n(layout);
    if (post) {
` },
    ],
  },
  {
    id: 'P7', file: '2048.cc',
    why: 'Each request is NUL-terminated at its real length, and a closed or failed connection ends its handler (the original could re-parse the previous request).',
    edits: [{
      old: c`    buffer[0] = '\0';
    if (read(client_socket, buffer, sizeof(buffer)) < 0) break;
    buffer[sizeof(buffer) - 1] = '\0';
`,
      new: c`    // bot2048 P7: terminate the request at its real length, and stop when the client closes
    // the connection or the read fails (the original re-parsed stale bytes then).
    ssize_t length = read(client_socket, buffer, sizeof(buffer) - 1);
    if (length <= 0) break;
    buffer[length] = '\0';
`,
    }],
  },
  {
    id: "P4'", file: '2048.cc',
    why: 'GET /reset clears the search cache, so every game starts from the same state as a game in batch mode (which clears it before each game).',
    edits: [{
      old: c`    buffer[length] = '\0';
`,
      new: c`    buffer[length] = '\0';

    // bot2048 P4': GET /reset clears the search cache. The bot calls it before each game, so every
    // game starts from the same state as a batch-mode game (batch mode clears it before each game).
    if (strncmp(buffer, "GET /reset", 10) == 0) {
      {
        std::lock_guard<std::mutex> lock(engine_mutex);
        Node::cache.Clear();
      }
      static const char ok[] = "HTTP/1.1 200 OK\n"
                               "Content-Type: text/plain\n"
                               "Content-Length: 2\n"
                               "\n"
                               "ok";
      if (write(client_socket, ok, sizeof(ok) - 1) < 0) break;
      continue;
    }
`,
    }],
  },
  {
    id: 'P6', file: 'tuple.h',
    why: 'The lookup tables are never written to disk (18-27 GB). Each process builds them in RAM as needed; the moves are the same.',
    edits: [{
      old: c`    tuple_moves.Save(kTupleFile, is_valid, save_threshold);
`,
      new: c`    // bot2048 P6: never write the tables to disk (18-27 GB). Every process builds them in RAM
    // as needed instead; the moves are the same, only the first lookup of a table is slow.
    (void)is_valid;
`,
    }],
  },
  {
    id: 'P8', file: 'tuple.h',
    why: 'Saved tables are never read either: they are always built in RAM, so no file in the working folder can affect the engine.',
    edits: [{
      old: c`    tuple_moves.Load(kTupleFile);
`,
      new: c`    // bot2048 P8: never read saved tables either (P6 means none are written). They are always
    // built in RAM, so no file in the working folder can affect the engine.
`,
    }],
  },
  {
    id: 'P9', file: 'array.h',
    why: 'mapped_data starts as nullptr. The original left it unset and compared it in operator[] even when no table file was loaded.',
    edits: [{
      old: c`    T* mapped_data;
`,
      new: c`    T* mapped_data = nullptr;  // bot2048 P9: was unset, yet compared in operator[] when no file was loaded
`,
    }],
  },
  {
    id: 'L64', file: 'tuple.h',
    why: "Table indices and counters are 64-bit on every platform. Windows' long is 32-bit, and the larger table has 21.8 billion entries (on Linux, long and int64_t are the same type).",
    edits: [
      { old: c`#include <stdio.h>
`, new: c`#include <stdint.h>
#include <stdio.h>
` },
      { old: c`  static const long kNumTuples = long(T0) * T1 * T2 * T3 * T4 * T5 * T6 * T7 *
                                 T8 * T9 * T10 * T11 * T12 * T13 * T14 * T15;
`, new: c`  // bot2048 L64: int64_t instead of long, here and below. Windows' long is 32-bit, and Tuple11
  // has 21.8 billion entries. On 64-bit Linux, long and int64_t are the same type.
  static const int64_t kNumTuples = int64_t(T0) * T1 * T2 * T3 * T4 * T5 * T6 * T7 *
                                    T8 * T9 * T10 * T11 * T12 * T13 * T14 * T15;
` },
      { old: c`  float Lookup(int v, int* m) const {
`, new: c`  float Lookup(int64_t v, int* m) const {
` },
      { old: c`    for (long i = 0; i < kNumTuples; ++i) {
`, new: c`    for (int64_t i = 0; i < kNumTuples; ++i) {
` },
      { old: c`    long CompactSmallTiles() const {
      long v = 0;
`, new: c`    int64_t CompactSmallTiles() const {
      int64_t v = 0;
` },
      { old: c`  int Decode(long* v) const {
`, new: c`  int Decode(int64_t* v) const {
` },
      { old: c`  void Decode(long v, int tile[]) const {
`, new: c`  void Decode(int64_t v, int tile[]) const {
` },
      { old: c`    static long progress_count = 0, progress_check = 1 << 20;
`, new: c`    static int64_t progress_count = 0, progress_check = 1 << 20;
` },
    ],
  },
  {
    id: 'L64', file: '2048.cc',
    why: 'The batch-mode score total is 64-bit, printed with PRId64.',
    edits: [
      { old: c`#include <ctype.h>
`, new: c`#include <ctype.h>
#include <inttypes.h>
` },
      { old: c`  long sum_game_scores = 0;
`, new: c`  int64_t sum_game_scores = 0;  // bot2048 L64: was long (32-bit on Windows)
` },
      { old: c`      printf("%d-game average %ld max ", i + 1, sum_game_scores / (i + 1));
`, new: c`      printf("%d-game average %" PRId64 " max ", i + 1, sum_game_scores / (i + 1));
` },
    ],
  },
  {
    id: 'L64', file: 'plan.h',
    why: 'A size_t was printed with %ld, which is wrong where long is 32-bit.',
    edits: [
      { old: c`size %ld\n", key,
`, new: c`size %llu\n", key,
` },
      { old: c`             Board::move_names[max_move], max_prob, depth, plan.size());
`, new: c`             Board::move_names[max_move], max_prob, depth,
             (unsigned long long)plan.size());  // bot2048 L64: size_t is not long on Windows
` },
    ],
  },
  {
    id: 'WIN', file: '2048.cc',
    why: 'Windows port, all inside #ifdef _WIN32 so other platforms compile the upstream code: Winsock2 sockets, _getch instead of termios, SO_EXCLUSIVEADDRUSE instead of SO_REUSEADDR.',
    edits: [
      // The three POSIX-only headers move into the #else branch of the platform block below.
      { old: c`#include <netinet/in.h>
`, new: '' },
      { old: c`#include <sys/socket.h>
`, new: '' },
      { old: c`#include <termios.h>
`, new: '' },
      { old: c`#include <ctype.h>
`, new: c`#ifdef _WIN32
// bot2048 WIN: Winsock2 for the server, conio for the interactive keys. NOMINMAX stops
// <windows.h> from defining min and max macros, which would break std::min and std::max.
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <conio.h>
#else
#include <netinet/in.h>
#include <sys/socket.h>
#include <termios.h>
#endif
#include <ctype.h>
` },
      { old: c`#include "tuple.h"
`, new: c`#include "tuple.h"

// bot2048 WIN: the socket calls that differ between Winsock2 and BSD sockets. The POSIX versions
// are exactly the calls the upstream code makes.
#ifdef _WIN32
typedef SOCKET socket_t;
static int ReadSocket(socket_t s, char* data, size_t size) {
  return recv(s, data, (int)size, 0);
}
static int WriteSocket(socket_t s, const char* data, size_t size) {
  return send(s, data, (int)size, 0);
}
static void CloseSocket(socket_t s) { closesocket(s); }
static void SocketError(const char* what) {
  fprintf(stderr, "%s: Winsock error %d\n", what, WSAGetLastError());
}
#else
typedef int socket_t;
static ssize_t ReadSocket(socket_t s, char* data, size_t size) {
  return read(s, data, size);
}
static ssize_t WriteSocket(socket_t s, const char* data, size_t size) {
  return write(s, data, size);
}
static void CloseSocket(socket_t s) { close(s); }
static void SocketError(const char* what) { perror(what); }
#endif
` },
      { old: c`char GetKey() {
  char buf = 0;
`, new: c`#ifdef _WIN32
// bot2048 WIN: _getch reads one key without echo, like the termios version below.
char GetKey() { return (char)_getch(); }
#else
char GetKey() {
  char buf = 0;
` },
      { old: c`  return (buf);
}
`, new: c`  return (buf);
}
#endif
` },
      { old: c`void RunAgent(int client_socket) {
`, new: c`void RunAgent(socket_t client_socket) {
` },
      { old: c`    ssize_t length = read(client_socket, buffer, sizeof(buffer) - 1);
`, new: c`    auto length = ReadSocket(client_socket, buffer, sizeof(buffer) - 1);
` },
      { old: c`      if (write(client_socket, ok, sizeof(ok) - 1) < 0) break;
`, new: c`      if (WriteSocket(client_socket, ok, sizeof(ok) - 1) < 0) break;
` },
      { count: 2, old: c`      if (write(client_socket, reply.c_str(), reply.size()) < 0) break;
`, new: c`      if (WriteSocket(client_socket, reply.c_str(), reply.size()) < 0) break;
` },
      { old: c`  close(client_socket);
}
`, new: c`  CloseSocket(client_socket);
}
` },
      { old: c`  // Creating socket file descriptor
  int server_socket;
  if ((server_socket = socket(AF_INET, SOCK_STREAM, 0)) == 0) {
    perror("In socket");
    exit(EXIT_FAILURE);
  }
  int enable = 1;
  if (setsockopt(server_socket, SOL_SOCKET, SO_REUSEADDR, &enable,
                 sizeof(enable)) < 0) {
    perror("In setsockopt");
    exit(EXIT_FAILURE);
  }
`, new: c`#ifdef _WIN32
  // bot2048 WIN: Winsock must be started before the first socket call.
  WSADATA wsa_data;
  if (WSAStartup(MAKEWORD(2, 2), &wsa_data) != 0) {
    fprintf(stderr, "In WSAStartup: failed\n");
    exit(EXIT_FAILURE);
  }
  socket_t server_socket = socket(AF_INET, SOCK_STREAM, 0);
  if (server_socket == INVALID_SOCKET) {
    SocketError("In socket");
    exit(EXIT_FAILURE);
  }
  // bot2048 WIN: on Windows, SO_REUSEADDR would let a second engine bind the port of a running
  // one and steal its connections. SO_EXCLUSIVEADDRUSE makes that bind fail instead.
  int enable = 1;
  if (setsockopt(server_socket, SOL_SOCKET, SO_EXCLUSIVEADDRUSE,
                 (const char*)&enable, sizeof(enable)) < 0) {
    SocketError("In setsockopt");
    exit(EXIT_FAILURE);
  }
#else
  // Creating socket file descriptor
  int server_socket;
  if ((server_socket = socket(AF_INET, SOCK_STREAM, 0)) == 0) {
    perror("In socket");
    exit(EXIT_FAILURE);
  }
  int enable = 1;
  if (setsockopt(server_socket, SOL_SOCKET, SO_REUSEADDR, &enable,
                 sizeof(enable)) < 0) {
    perror("In setsockopt");
    exit(EXIT_FAILURE);
  }
#endif
` },
      { old: c`    perror("In bind");
`, new: c`    SocketError("In bind");
` },
      { old: c`    perror("In listen");
`, new: c`    SocketError("In listen");
` },
      { old: c`    const int addrlen = sizeof(address);
    int client_socket;
    if ((client_socket = accept(server_socket, (struct sockaddr*)&address,
                                (socklen_t*)&addrlen)) < 0) {
      perror("In accept");
      exit(EXIT_FAILURE);
    }
`, new: c`#ifdef _WIN32
    int addrlen = sizeof(address);
    socket_t client_socket =
        accept(server_socket, (struct sockaddr*)&address, &addrlen);
    if (client_socket == INVALID_SOCKET) {
      // bot2048 WIN: a client that reset its connection before it was accepted is not a
      // server failure (Linux does not report that case at all).
      if (WSAGetLastError() == WSAECONNRESET) continue;
      SocketError("In accept");
      exit(EXIT_FAILURE);
    }
#else
    const int addrlen = sizeof(address);
    int client_socket;
    if ((client_socket = accept(server_socket, (struct sockaddr*)&address,
                                (socklen_t*)&addrlen)) < 0) {
      perror("In accept");
      exit(EXIT_FAILURE);
    }
#endif
` },
      { old: c`  close(server_socket);
`, new: c`  CloseSocket(server_socket);
` },
    ],
  },
  {
    id: 'WIN', file: 'tuple.h',
    why: 'Windows has no <sys/mman.h>; tuple.h includes it but uses nothing from it.',
    edits: [{
      old: c`#include <sys/mman.h>
`,
      new: c`#ifndef _WIN32  // bot2048 WIN: Windows has no mmap (nothing here uses it)
#include <sys/mman.h>
#endif
`,
    }],
  },
  {
    id: 'WIN', file: 'array.h',
    why: 'Windows has no mmap, so table files are not supported there: Load and Save return false. This project never calls them on any platform (P6, P8).',
    edits: [
      { old: c`#include <sys/mman.h>
`, new: c`#ifndef _WIN32  // bot2048 WIN: Windows has no mmap
#include <sys/mman.h>
#endif
` },
      { old: c`    bool Load(const char* file) {
`, new: c`#ifdef _WIN32
    // bot2048 WIN: Windows has no mmap, so table files are not supported there. This project
    // never saves or loads tables on any platform (patches P6 and P8).
    bool Load(const char*) { return false; }
    bool Save(const char*, std::function<bool(const T&)>, double = 0) { return false; }
#else
    bool Load(const char* file) {
` },
      { old: c`      close(fd);
      printf("done\n");
      return true;
    }
`, new: c`      close(fd);
      printf("done\n");
      return true;
    }
#endif  // _WIN32
` },
    ],
  },
  {
    id: 'W', file: '2048.cc',
    why: 'New flag -W: exit as soon as stdin reaches end-of-file. The bot keeps a pipe on the engine\'s stdin, so when the bot ends for any reason the engine ends too and frees its memory.',
    edits: [
      { old: c`int main(int argc, char* argv[]) {
`, new: c`// bot2048 W: with -W the engine exits as soon as its standard input reaches end-of-file. The bot
// starts the engine with a pipe on stdin and never writes to it. When the bot ends for any reason,
// a crash or a forced kill included, the system closes the pipe, the read below returns and the
// engine ends at once, freeing its tables (up to ~27 GB) instead of running on with nobody to use it.
void StartStdinWatchdog() {
  std::thread([] {
    char sink[256];
#ifdef _WIN32
    HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    DWORD got = 0;
    while (ReadFile(input, sink, sizeof(sink), &got, nullptr) && got > 0) {
    }
    // TerminateProcess ends every thread at once, even one that is busy building tables.
    TerminateProcess(GetCurrentProcess(), 0);
#else
    ssize_t got;
    while ((got = read(0, sink, sizeof(sink))) > 0 || (got < 0 && errno == EINTR)) {
    }
    _exit(0);
#endif
  }).detach();
}

int main(int argc, char* argv[]) {
` },
      { old: c`"d:i:p:s:vIL:O:P:R:S:T"`, new: c`"d:i:p:s:vIL:O:P:R:S:TW"` },
      { old: c`      case 'T':
        options.tuple_moves = false;
        break;
`, new: c`      case 'T':
        options.tuple_moves = false;
        break;
      case 'W':  // bot2048 W: exit when stdin reaches end-of-file
        StartStdinWatchdog();
        break;
` },
    ],
  },
];

const sha256 = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const countOf = (text, part) => text.split(part).length - 1;

// Returns { outDir, files: { name: sha256 of the patched file } }. Throws on any mismatch, before writing.
export function patchEngine({ upstreamDir = UPSTREAM_DIR, outDir = DEFAULT_OUT, log = console.log } = {}) {
  const texts = {};
  for (const [name, want] of Object.entries(SOURCES)) {
    const file = path.join(upstreamDir, name);
    if (!fs.existsSync(file)) throw new Error(`missing upstream file ${file}`);
    // A Windows git checkout may have turned LF into CRLF; the patches and hashes use LF.
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const got = sha256(text);
    if (got !== want) throw new Error(`${file} is not the pristine upstream file (sha256 ${got}, expected ${want})`);
    texts[name] = text;
  }
  for (const patch of PATCHES) {
    let text = texts[patch.file];
    for (const edit of patch.edits) {
      const want = edit.count ?? 1;
      const found = countOf(text, edit.old);
      if (found !== want) {
        throw new Error(`patch ${patch.id} on ${patch.file}: expected ${want} match(es), found ${found}, for:\n${edit.old}`);
      }
      text = text.split(edit.old).join(edit.new);
    }
    texts[patch.file] = text;
  }
  fs.mkdirSync(outDir, { recursive: true });
  const files = {};
  for (const [name, text] of Object.entries(texts)) {
    fs.writeFileSync(path.join(outDir, name), text);
    files[name] = sha256(text);
  }
  const ids = [...new Set(PATCHES.map(p => p.id))];
  log(`patched sources written to ${outDir} (${ids.join(', ')})`);
  return { outDir, files };
}

// Command line: node engine/patch-engine.mjs [--out DIR]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  const outDir = i > 0 ? path.resolve(process.argv[i + 1]) : DEFAULT_OUT;
  try {
    patchEngine({ outDir });
  } catch (e) {
    console.error(`patch-engine: ${e.message}`);
    process.exit(1);
  }
}
