<div align="center">

<img src="assets/banner.svg" alt="redis-wire: a Redis RESP2/RESP3 wire-protocol server in Node.js — a stock redis-cli connects and gets +OK" width="100%" />

### 🔌 A Redis wire server you can point real clients at

A zero-dependency Node.js server that speaks **RESP2 and RESP3 over plain TCP**, so `redis-cli`, `ioredis` or `redis-py` connects unmodified — plus a **conformance harness** that byte-diffs its replies against a real `redis-server`.

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Runtime dependencies](https://img.shields.io/badge/runtime_dependencies-0-3B82F6?style=for-the-badge)](#-scope-and-limits)
[![Conformance](https://img.shields.io/badge/conformance-1262%2F1262_steps-22D3A6?style=for-the-badge&logo=redis&logoColor=white)](#-conformance-the-deeper-axis)
[![Tests](https://img.shields.io/badge/tests-109_passing-22D3A6?style=for-the-badge)](#-tests)
[![License](https://img.shields.io/badge/license-MIT-22C55E?style=for-the-badge)](LICENSE)
[![Status](https://img.shields.io/badge/status-slice_8-FBBF24?style=for-the-badge)](#-scope-and-limits)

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
npm test                 # 109 tests (node --test)
npm run conformance      # 44 sessions · 1,262 steps vs recorded goldens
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

The harness replays **44 scripted sessions (1,262 steps)** from `conformance/sessions.json` and diffs every reply against what a real server sent.

```
$ npm run conformance
redis-wire 44/44 sessions, 1262 steps compared vs recorded golden transcripts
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
  PASS watch-resp2      81 steps
  PASS watch-resp3      13 steps
  PASS hscan-sscan-resp2 22 steps
  PASS zsets-resp2      56 steps
  PASS zscores-resp2    19 steps
  PASS zrange-resp2     38 steps
  PASS zscan-resp2      12 steps
  PASS zsets-resp3      22 steps
  PASS multidb-resp2    42 steps
  PASS keys-move-copy-resp2 74 steps
  PASS conn-state-resp2 30 steps
  PASS conn-state-resp3 12 steps
  PASS reset-resp2       8 steps
  PASS zpop-resp2       18 steps
  PASS zrandmember-resp2 23 steps
  PASS zlexcount-resp2  12 steps
  PASS zremrange-resp2  20 steps
  PASS swapdb-resp2     31 steps
  PASS zunion-resp2     30 steps
  PASS zsets-extras-resp3 21 steps
  PASS strings-core-resp2 54 steps
  PASS lists-core-resp2 69 steps
  PASS sets-core-resp2  84 steps
  PASS expiry-core-resp2 38 steps
  PASS core-resp3       35 steps
  PASS zrangebyscore-resp2 25 steps
  PASS zrangebylex-resp2 32 steps
  PASS zrangestore-resp2 30 steps
  PASS zdiff-resp2      53 steps
  PASS zsets-gaps-resp3 15 steps
```

- **Golden transcripts** in `conformance/golden/` were captured on **2026-12-26** from **`redis-server 8.12.2`** (the `redis:8-alpine` container) and re-captured for slice #8; each file records its `captured_from` string.
- **Live differential** runs the same sessions against a real server and diffs both sides directly:

  ```sh
  REDIS_URL=redis://127.0.0.1:6379 node scripts/conformance.mjs
  # redis-wire 44/44 sessions, 1262 steps compared vs live redis
  ```

- What is compared: **raw RESP bytes** — reply type (`+ - : $ * % ~ > # _ ,`), bulk lengths, error wording and order. That includes the corners mocks skip: RESP3 maps/sets/push frames, `HELLO 3` negotiation, inline commands, pipelining order, `BLPOP` wake-ups across connections, and the RESP2 rule that `PUBLISH` is rejected while subscribed.
- One documented exception: the `HELLO` reply carries server-specific `version`, connection `id` and the `modules` array. Those three fields are normalised; the rest of the map is compared field by field ([`src/conformance.js`](src/conformance.js)).
- `conformance/report.json` is the last run's report. `test/conformance.test.js` also proves the harness **catches** a wrong byte, and re-runs the live diff whenever `REDIS_URL` is set.

> Honest scope note: 1,262 steps is a real, reproducible slice — not "Redis-complete". The claim is byte parity on the cases we ship, and the harness is how you grow it.

## 🧱 How it works

<img src="assets/flow.svg" alt="Architecture: clients connect over TCP to an incremental RESP parser, a command table and an in-memory store with lazy expiry and an injectable clock; pub/sub push frames and blocking list waiters sit alongside. A conformance harness replays 44 sessions and byte-diffs replies against redis-server 8.12.2." width="100%" />

- **`src/resp.js`** — streaming RESP2/RESP3 parser (every type byte above) + protocol-aware encoder. Partial chunks are kept until a frame completes.
- **`src/server.js`** — TCP server with 16 per-DB stores, per-client command queue (pipelining keeps reply order), per-client DB/name state, inline commands, `HELLO` protocol switching, `RESET`, pub/sub fan-out, blocking waiters.
- **`src/commands.js`** — **118 commands**: strings (`SET` with `EX/PX/NX/XX/KEEPTTL`, `GET`, `GETDEL`, `GETEX`, `INCR*`, `DECR*`, `APPEND`, `STR/LEN`/`RANGE`/`SETRANGE`, `MGET`, `MSET`, `MSETNX`, `SETNX`), hashes, lists (`LPUSH/RPUSH/LPOP/RPOP/LRANGE/LLEN`, `LTRIM`, `LINSERT`, `LPOS`, `LMOVE`, `RPOPLPUSH`, `BLPOP/BRPOP`), sets (`SADD/SREM/SMEMBERS/SISMEMBER/SCARD`, `SINTER`/`SUNION`/`SDIFF` + `STORE` variants, `SMOVE`, `SPOP`, `SRANDMEMBER`), `SCAN` with `MATCH`/`COUNT`/`TYPE`, `INCRBYFLOAT`, `EXPIRE`, `PEXPIRE`, `EXPIREAT`, `TTL`, `PTTL`, `EXPIRETIME`, `PEXPIRETIME`, `PERSIST`, `TYPE`, `DEL`, `EXISTS`, transactions (`MULTI`/`EXEC`/`DISCARD`, `WATCH`/`UNWATCH`), `HSCAN`/`SSCAN`/`ZSCAN` (`MATCH`/`COUNT`/`HSCAN NOVALUES`), sorted sets (`ZADD` with `NX/XX/GT/LT/CH/INCR`, `ZSCORE`, `ZCARD`, `ZCOUNT`, `ZRANK`/`ZREVRANK` with `WITHSCORE`, `ZRANGE` with `REV`/`BYSCORE`/`BYLEX`/`WITHSCORES`/`LIMIT`, `ZREM`, `ZINCRBY`, `ZPOPMIN`/`ZPOPMAX`, `ZRANDMEMBER`, `ZLEXCOUNT`, `ZREMRANGEBYRANK`/`ZREMRANGEBYSCORE`, `ZUNIONSTORE`/`ZINTERSTORE` with `WEIGHTS`/`AGGREGATE`, `ZRANGEBYSCORE`/`ZREVRANGEBYSCORE`, `ZRANGEBYLEX`/`ZREVRANGEBYLEX`, `ZREMRANGEBYLEX`, `ZRANGESTORE`, `ZDIFF`/`ZDIFFSTORE`, `ZINTERCARD`), pattern subscriptions (`PSUBSCRIBE`/`PUNSUBSCRIBE` + `pmessage`), 16 databases (`SELECT`, `DBSIZE`, `FLUSHDB`, `FLUSHALL`, `KEYS`, `RANDOMKEY`, `MOVE`, `COPY [DB n] [REPLACE]`, `SWAPDB`), and connection state (`HELLO`, `CLIENT SETNAME/GETNAME/ID/SETINFO`, `RESET`, `COMMAND`, `INFO`).
- **`src/store.js`** — in-memory keyspace with **lazy expiry**, a **sampled active-expiry tick**, per-key **modification versions** (for `WATCH`) and an **injectable clock**, so expiry and locking tests are deterministic instead of timing-dependent.
- **`src/client.js`** — tiny RESP client used by tests and the capture script; not part of the public promise.
- **`src/conformance.js`** + **`scripts/`** — session runner, byte diff and golden capture.

Error wording matches `redis-server` on the tested paths (e.g. `WRONGTYPE Operation against a key holding the wrong kind of value`, `ERR value is not an integer or out of range`, `ERR increment or decrement would overflow`). Integers are 64-bit and overflow like Redis (`INCR` at `i64::MAX` errors; `DECR` returns the next value down).

**Active expiry** is separate from lazy expiry: `server.expireTick()` samples up to `sample` keys with a TTL (rotating cursor), deletes those already expired, and repeats while more than 25% of a sample was expired — a small deterministic take on Redis's `activeExpireCycle`. Pass `createServer({ activeExpiry: { intervalMs: 100, sample: 20 } })` for a background timer (default off). Expiry deletions bump the key's version, so a client `WATCH`ing that key sees `EXEC` return nil.

## 📋 Scope and limits

**Deliberately small MVP (slice #8):**

- **16 databases (0–15)** with separate keyspaces, `DBSIZE`, `FLUSHDB`/`FLUSHALL` (accept `ASYNC`/`SYNC` but flush synchronously), `KEYS` globs, `RANDOMKEY`, `MOVE`, `COPY [DB n] [REPLACE]` (deep copies; TTL kept), `SWAPDB` (signals existing watched keys in either DB, like Redis), and `RESET` (clears name, DB selection, `MULTI`, watches, subscriptions and RESP3 back to RESP2). `WATCH` is scoped to the DB where it was issued. No `AUTH`/ACL, persistence, replication, clustering, TLS, Lua or streams.
- Core strings/lists/sets now match Redis 8: `GETEX` (`EX/PX/EXAT/PXAT/PERSIST`) touches the key only when the TTL actually changes; `SETRANGE` pads with NUL bytes; `MSETNX` is all-or-nothing; `LPOS` implements `RANK`/`COUNT`/`MAXLEN` exactly on the probed cases; `LMOVE` checks the destination type before popping; set algebra orders integer members numerically and returns RESP3 sets (`~`) for `SINTER`/`SUNION`/`SDIFF` while `SPOP count` is a set and `SRANDMEMBER count` stays an array. Not implemented: `GETSET`, `BIT*` commands, `LMPOP`/`BLMPOP`, `SINTERCARD`, `OBJECT`, expiry options (`NX/XX/GT/LT` on `EXPIRE`/`EXPIREAT`/`PEXPIRE`). `KEYS` returns keys in our insertion order (Redis dict order is undefined; goldens use single-key matches, multi-key results are tested order-insensitively). `RANDOMKEY` uses `Math.random()`, so the goldens only pin the empty and single-key cases. `FLUSHDB`/`FLUSHALL` signal only watched keys that exist at flush time, matching Redis (verified: `WATCH ghost` + `FLUSHALL` does **not** abort).
- `WATCH`/`UNWATCH` implement optimistic locking with per-key modification versions: any write (including lazy or active expiry deletions and `FLUSHALL`) between `WATCH` and `EXEC` makes `EXEC` return nil (RESP2 `*-1` / RESP3 `_`). `WATCH` inside `MULTI` errors; `UNWATCH` inside `MULTI` is queued; `RESET` is not implemented. Blocking commands inside `EXEC` work but are not in the golden matrix.
- `SCAN`/`HSCAN`/`SSCAN`/`ZSCAN` cursors are **opaque**: byte-goldens cover completed scans (cursor `0`) and small collections (Redis listpack/intset behaviour returns everything in one call), while multi-step cursor values follow our own paging scheme, not Redis's hash-table cursors. `MATCH`/`COUNT` are supported on all three; `TYPE` only on `SCAN`; `HSCAN NOVALUES` is supported (and rejected on the others).
- `INCRBYFLOAT` uses IEEE doubles; Redis uses `long double`. Results on the simple decimal cases in the goldens match byte-for-byte, but extreme magnitudes can differ in the last digits.
- Sorted sets: scores are IEEE doubles; `ZSCORE`/`ZINCRBY`/`ZADD INCR` return bulk strings in RESP2 and **doubles** in RESP3; `ZRANGE ... WITHSCORES`, `ZPOPMIN`/`ZPOPMAX` with a count, and `ZRANDMEMBER ... WITHSCORES` return **nested `[member, score]` pairs** in RESP3 (flat arrays in RESP2, except `ZPOPMIN`/`ZPOPMAX` **without** a count, which stay a flat pair even in RESP3 — as Redis 8 does). Score formatting was matched against the probe thresholds (`1e20 → 1e+20`, `1e-7 → 1e-7`, `1e18` fixed, `-0 → 0`); boundary behaviour between those thresholds is untested. Ties order bytewise by member. `ZUNIONSTORE`/`ZINTERSTORE` treat sets as score 1 and overwrite (or delete) the destination. The legacy range aliases (`ZRANGEBYSCORE`/`ZREVRANGEBYSCORE`, `ZRANGEBYLEX`/`ZREVRANGEBYLEX`) mirror `ZRANGE`; `ZRANGESTORE` stores the selected range (deleting the destination when empty); `ZDIFF`/`ZDIFFSTORE`/`ZINTERCARD` accept zsets and sets (sets as score 1) and use the numkeys form. Not implemented: `ZRANDMEMBER` multi-member ordering is random (goldens pin the empty/single-member forms).
- Expiry has both paths: **lazy** deletion on read and a **sampled active-expiry tick** (`server.expireTick()`, opt-in background timer via `activeExpiry.intervalMs`, default off so tests stay deterministic). The sampling heuristic is a simplification of Redis's active-expire cycle; keys without a TTL are never candidates.
- Blocking: `BLPOP`/`BRPOP` on list keys, FIFO across waiters. Wake-ups are cross-connection; waiters time out to `*-1` (RESP2) / `_` (RESP3).
- Set ordering approximates Redis's small-object rules: all-integer members are ordered numerically (intset up to 512 entries), other members keep insertion order (listpack up to 128). Above those thresholds we page instead of emulating the real encodings.
- `HELLO` reports the version captured from `redis-server 8.12.2` and an empty module list; pub/sub replies are the frames shown in the goldens.
- **Not published to npm yet** — use `npm install github:Lebyy/redis-wire` or vendor `src/`.

**What would falsify the pitch:** if the harness shows lower fidelity than `ioredis-mock` on supported commands, or a ready Node RESP3 server ships first. Neither is true for this slice as of 2026-12-26.

## 🧨 Tests

```sh
npm test          # 109 tests, node:test, no dependencies
```

- `test/resp.test.js` — encodings for RESP2 vs RESP3, incremental parsing, binary safety.
- `test/commands.test.js` — command semantics, 64-bit arithmetic, error wording, expiry via the injected clock, RESP3 negotiation, inline protocol, pipelining order.
- `test/blocking.test.js` — blocking wake-up, reply ordering behind a block, FIFO waiters, timeout forms, waiter cleanup.
- `test/pubsub.test.js` — subscribe/publish/unsubscribe in RESP2 and RESP3, subscriber fan-out, RESP2 subscribed-mode restriction.
- `test/slice2.test.js` — MULTI/EXEC/DISCARD (queue-time vs runtime errors, EXECABORT, nested MULTI), SCAN cursors + glob MATCH/TYPE, INCRBYFLOAT formatting/errors, pattern pub/sub deliveries.
- `test/slice3.test.js` — WATCH/UNWATCH (own vs other writes, cleared by EXEC/DISCARD/UNWATCH, no-op writes, EXECABORT precedence, RESP3 nil, expiry invalidation), HSCAN/SSCAN small-encoding vs paged behaviour, active-expiry tick sampling and background interval.
- `test/slice4.test.js` — ZADD flag matrix (NX/XX/GT/LT/CH/INCR), score formatting thresholds, tie ordering, ZRANGE/`BYSCORE`/`BYLEX`/`LIMIT`, RESP3 doubles/nested pairs, ZREM/ZINCRBY lifecycle, ZSCAN paging, WATCH invalidation by writes vs no-op ZADD.
- `test/slice5.test.js` — SELECT isolation and error wording, per-DB `DBSIZE`/`SCAN`/`KEYS`, `FLUSHDB` vs `FLUSHALL` scoping and watch invalidation, `MOVE`/`COPY` across DBs (occupied targets, REPLACE, deep copies, TTL, invalid DB), KEYS globs/RANDOMKEY, CLIENT SETNAME/GETNAME rules, RESET semantics, cross-DB WATCH scoping.
- `test/slice6.test.js` — ZPOPMIN/ZPOPMAX order/counts/ties/RESP3 shapes, ZRANDMEMBER counts and WITHSCORES, ZLEXCOUNT, ZREMRANGEBYRANK/SCORE, ZUNIONSTORE/ZINTERSTORE weights/aggregates/sets/errors, SWAPDB data swap, errors and watch signalling.
- `test/slice7.test.js` — GETDEL/GETEX (incl. injected-clock EXAT/PXAT), SETRANGE/GETRANGE/MSETNX, LTRIM/LINSERT/LPOS/LMOVE/RPOPLPUSH (rotation, wrong-typed destinations), set algebra + STORE variants, SMOVE/SPOP/SRANDMEMBER counts, EXPIREAT/PEXPIRE/EXPIRETIME/PEXPIRETIME/PERSIST, WATCH invalidation.
- `test/slice8.test.js` — legacy range aliases, `ZREMRANGEBYLEX`, `ZRANGESTORE` (all forms, dest-as-source, empty-dest deletion), `ZDIFF`/`ZDIFFSTORE`/`ZINTERCARD` (numkeys errors, sets input, LIMIT), WATCH touch cases.
- `test/conformance.test.js` — all golden sessions byte-for-byte, plus the live differential when `REDIS_URL` is set.

CI runs on Node **20** and **22** with a `redis:8-alpine` service container, so the live differential is part of every push — see [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## 🗺️ Next slices

- Next: `GETSET`, `LMPOP`/`BLMPOP`, `SINTERCARD`, `BIT*`, `OBJECT`, expiry options; active-expiry tuning; then publish to npm.
- Optional: a `redis-wire` CLI flag to serve a test fixture from disk.

## 📜 License

[MIT](LICENSE) © 2026 Lebyy
