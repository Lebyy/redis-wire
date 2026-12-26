<div align="center">

<img src="assets/banner.svg" alt="redis-wire: a Redis RESP2/RESP3 wire-protocol server in Node.js — a stock redis-cli connects and gets +OK" width="100%" />

### 🔌 A Redis wire server you can point real clients at

A zero-dependency Node.js server that speaks **RESP2 and RESP3 over plain TCP**, so `redis-cli`, `ioredis` or `redis-py` connects unmodified — plus a **conformance harness** that byte-diffs its replies against a real `redis-server`.

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Runtime dependencies](https://img.shields.io/badge/runtime_dependencies-0-3B82F6?style=for-the-badge)](#-scope-and-limits)
[![Conformance](https://img.shields.io/badge/conformance-243%2F243_steps-22D3A6?style=for-the-badge&logo=redis&logoColor=white)](#-conformance-the-deeper-axis)
[![Tests](https://img.shields.io/badge/tests-49_passing-22D3A6?style=for-the-badge)](#-tests)
[![License](https://img.shields.io/badge/license-MIT-22C55E?style=for-the-badge)](LICENSE)
[![Status](https://img.shields.io/badge/status-slice_2-FBBF24?style=for-the-badge)](#-scope-and-limits)

[**Why**](#-why-this-exists) · [**Run it**](#-run-it) · [**Conformance**](#-conformance-the-deeper-axis) · [**How it works**](#-how-it-works) · [**Scope**](#-scope-and-limits)

</div>

---

## ✨ Why this exists

Most TypeScript tests that "mock Redis" never touch the protocol. The two options people reach for in 2026:

| Approach | Downloads / stars (verified 2026-12-26) | What it actually is |
|---|---|---|
| `ioredis-mock` | **14,421,588** npm dl/mo | in-process mock of the *client* — no TCP, no RESP frames |
| `redis-memory-server` | **1,576,571** npm dl/mo | downloads and spawns a real `redis-server` binary |
| `miniredis` | **3,647★** (Go) | a real RESP server, but Go only |

Numbers pulled live from the npm downloads API and the GitHub REST API when the gate was written (2026-12-26).

**The gap:** no pure-Node package answers the question *"does this reply match what a real server puts on the wire?"* `redis-wire` is a real TCP server, and its differentiator is the harness that **compares raw reply bytes** against `redis-server` — not parsed values, not "close enough".

## 🚀 Run it

Requires **Node.js 20+**. There is no install step — the package has **zero dependencies**.

```sh
npm test                 # 49 tests (node --test)
npm run conformance      # 14 sessions · 243 steps vs recorded goldens
npm start                # listen on 127.0.0.1:6379 (or --port 6380)
```

Point a stock client at it:

```sh
redis-cli -p 6380 PING          # PONG
redis-cli -p 6380 SET k v       # OK
redis-cli -3 -p 6380 HGETALL h   # %2 f → 1  g → 2   (RESP3 map; -3 negotiates HELLO 3)
```

Or from Node:

```js
import { createServer } from 'redis-wire';
const server = await createServer().listen(6380);
// redis://127.0.0.1:6380 — use any Redis client you already have
```

## 🧪 Conformance — the deeper axis

The harness replays **14 scripted sessions (243 steps)** from `conformance/sessions.json` and diffs every reply against what a real server sent.

```
$ npm run conformance
redis-wire 14/14 sessions, 243 steps compared vs recorded golden transcripts
  PASS strings-resp2    50 steps
  PASS hashes-resp2     17 steps
  PASS lists-resp2      23 steps
  PASS sets-resp2       14 steps
  PASS resp3-types      24 steps
  PASS pubsub-resp2      9 steps
  PASS pubsub-resp3      8 steps
  PASS blocking-resp2    8 steps
  PASS tx-resp2         31 steps
  PASS scan-resp2       13 steps
  PASS floats-resp2     21 steps
  PASS psub-resp2       13 steps
  PASS psub-resp3        8 steps
  PASS floats-resp3      4 steps
```

- **Golden transcripts** in `conformance/golden/` were captured on **2026-12-26** from **`redis-server 8.12.2`** (the `redis:8-alpine` container) and re-captured for slice #2; each file records its `captured_from` string.
- **Live differential** runs the same sessions against a real server and diffs both sides directly:

  ```sh
  REDIS_URL=redis://127.0.0.1:6379 node scripts/conformance.mjs
  # redis-wire 14/14 sessions, 243 steps compared vs live redis
  ```

- What is compared: **raw RESP bytes** — reply type (`+ - : $ * % ~ > # _ ,`), bulk lengths, error wording and order. That includes the corners mocks skip: RESP3 maps/sets/push frames, `HELLO 3` negotiation, inline commands, pipelining order, `BLPOP` wake-ups across connections, and the RESP2 rule that `PUBLISH` is rejected while subscribed.
- One documented exception: the `HELLO` reply carries server-specific `version`, connection `id` and the `modules` array. Those three fields are normalised; the rest of the map is compared field by field ([`src/conformance.js`](src/conformance.js)).
- `conformance/report.json` is the last run's report. `test/conformance.test.js` also proves the harness **catches** a wrong byte, and re-runs the live diff whenever `REDIS_URL` is set.

> Honest scope note: 243 steps is a real, reproducible slice — not "Redis-complete". The claim is byte parity on the cases we ship, and the harness is how you grow it.

## 🧱 How it works

<img src="assets/flow.svg" alt="Architecture: clients connect over TCP to an incremental RESP parser, a command table and an in-memory store with lazy expiry and an injectable clock; pub/sub push frames and blocking list waiters sit alongside. A conformance harness replays 14 sessions and byte-diffs replies against redis-server 8.12.2." width="100%" />

- **`src/resp.js`** — streaming RESP2/RESP3 parser (every type byte above) + protocol-aware encoder. Partial chunks are kept until a frame completes.
- **`src/server.js`** — TCP server, per-client command queue (pipelining keeps reply order), inline commands, `HELLO` protocol switching, pub/sub fan-out, blocking waiters.
- **`src/commands.js`** — **55 commands**: strings (`SET` with `EX/PX/NX/XX/KEEPTTL`, `GET`, `INCR*`, `DECR*`, `APPEND`, `STRLEN`, `MGET`, `MSET`, `SETNX`), hashes, lists (`LPUSH/RPUSH/LPOP/RPOP/LRANGE/LLEN`, `BLPOP/BRPOP`), sets, `SCAN` with `MATCH`/`COUNT`/`TYPE`, `INCRBYFLOAT`, `EXPIRE`/`TTL`/`PTTL`, `TYPE`, `DEL`, `EXISTS`, transactions (`MULTI`/`EXEC`/`DISCARD`), pattern subscriptions (`PSUBSCRIBE`/`PUNSUBSCRIBE` + `pmessage`), and server commands (`HELLO`, `CLIENT`, `SELECT`, `FLUSHALL`, `COMMAND`, `INFO`).
- **`src/store.js`** — in-memory keyspace with **lazy expiry** and an **injectable clock**, so `EXPIRE`/`TTL` tests are deterministic instead of timing-dependent.
- **`src/client.js`** — tiny RESP client used by tests and the capture script; not part of the public promise.
- **`src/conformance.js`** + **`scripts/`** — session runner, byte diff and golden capture.

Error wording matches `redis-server` on the tested paths (e.g. `WRONGTYPE Operation against a key holding the wrong kind of value`, `ERR value is not an integer or out of range`, `ERR increment or decrement would overflow`). Integers are 64-bit and overflow like Redis (`INCR` at `i64::MAX` errors; `DECR` returns the next value down).

## 📋 Scope and limits

**Deliberately small MVP (slice #2):**

- Single database (`SELECT` is accepted, everything lives in DB 0); no persistence, replication, clustering, TLS, auth/ACL, Lua, streams or `SWAPDB`.
- No `WATCH`/`UNWATCH` (optimistic locking); `MULTI` without `WATCH` only. Blocking commands inside `EXEC` work but are not in the golden matrix.
- `SCAN` cursors are **opaque**: byte-goldens cover completed scans (cursor `0`), while multi-step cursor values follow our own paging scheme, not Redis's hash-table cursors. `MATCH`/`COUNT`/`TYPE` are supported; `HSCAN`/`SSCAN`/`ZSCAN` are not.
- `INCRBYFLOAT` uses IEEE doubles; Redis uses `long double`. Results on the simple decimal cases in the goldens match byte-for-byte, but extreme magnitudes can differ in the last digits.
- Expiry is **lazy only** (no active-expiry cycle), which is visible only under a deterministic clock.
- Blocking: `BLPOP`/`BRPOP` on list keys, FIFO across waiters. Wake-ups are cross-connection; waiters time out to `*-1` (RESP2) / `_` (RESP3).
- Set ordering follows Redis's small-object rules for the tested cases: all-integer members are ordered numerically (intset), other members keep insertion order (listpack). Large-set encodings are not emulated.
- `HELLO` reports the version captured from `redis-server 8.12.2` and an empty module list; pattern subscriptions do not support `PSUBSCRIBE`-only reply-mode tricks beyond the frames shown.
- **Not published to npm yet** — use `npm install github:Lebyy/redis-wire` or vendor `src/`.

**What would falsify the pitch:** if the harness shows lower fidelity than `ioredis-mock` on supported commands, or a ready Node RESP3 server ships first. Neither is true for this slice as of 2026-12-26.

## 🧨 Tests

```sh
npm test          # 49 tests, node:test, no dependencies
```

- `test/resp.test.js` — encodings for RESP2 vs RESP3, incremental parsing, binary safety.
- `test/commands.test.js` — command semantics, 64-bit arithmetic, error wording, expiry via the injected clock, RESP3 negotiation, inline protocol, pipelining order.
- `test/blocking.test.js` — blocking wake-up, reply ordering behind a block, FIFO waiters, timeout forms, waiter cleanup.
- `test/pubsub.test.js` — subscribe/publish/unsubscribe in RESP2 and RESP3, subscriber fan-out, RESP2 subscribed-mode restriction.
- `test/slice2.test.js` — MULTI/EXEC/DISCARD (queue-time vs runtime errors, EXECABORT, nested MULTI), SCAN cursors + glob MATCH/TYPE, INCRBYFLOAT formatting/errors, pattern pub/sub deliveries.
- `test/conformance.test.js` — all golden sessions byte-for-byte, plus the live differential when `REDIS_URL` is set.

CI runs on Node **20** and **22** with a `redis:8-alpine` service container, so the live differential is part of every push — see [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## 🗺️ Next slices

- Grow the harness: `WATCH`, `HSCAN`/`SSCAN`, active expiry, then publish to npm.
- Optional: a `redis-wire` CLI flag to serve a test fixture from disk.

## 📜 License

[MIT](LICENSE) © 2026 Lebyy
