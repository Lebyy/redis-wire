import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';

/* ------------------------------------------------------- SELECT / per-DB */

test('SELECT isolates keyspaces; out-of-range and non-integer errors match Redis', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('SELECT', '0')), '+OK\r\n');
    assert.equal(text(await c.send('SELECT', '15')), '+OK\r\n');
    await c.send('SELECT', '0');
    assert.equal(text(await c.send('SELECT', '16')), '-ERR DB index is out of range\r\n');
    assert.equal(text(await c.send('SELECT', '-1')), '-ERR DB index is out of range\r\n');
    assert.equal(text(await c.send('SELECT', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('SELECT', '1.5')), '-ERR value is not an integer or out of range\r\n');

    await c.send('SET', 'a', '1');
    await c.send('SELECT', '1');
    assert.equal(text(await c.send('GET', 'a')), '$-1\r\n');
    await c.send('SET', 'a', '2');
    assert.equal(text(await c.send('GET', 'a')), '$1\r\n2\r\n');
    assert.equal(text(await c.send('DBSIZE')), ':1\r\n');
    assert.equal(text(await c.send('TYPE', 'a')), '+string\r\n');
    assert.equal(text(await c.send('SCAN', '0')), '*2\r\n$1\r\n0\r\n*1\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('KEYS', '*')), '*1\r\n$1\r\na\r\n');

    await c.send('SELECT', '0');
    assert.equal(text(await c.send('GET', 'a')), '$1\r\n1\r\n');
    assert.equal(text(await c.send('DBSIZE')), ':1\r\n');
  } finally { await ctx.close(); }
});

test('SELECT inside MULTI applies to later queued commands', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('MULTI');
    assert.equal(text(await c.send('SELECT', '1')), '+QUEUED\r\n');
    assert.equal(text(await c.send('SET', 'm', '1')), '+QUEUED\r\n');
    assert.equal(text(await c.send('EXEC')), '*2\r\n+OK\r\n+OK\r\n');
    assert.equal(text(await c.send('GET', 'm')), '$1\r\n1\r\n');
    await c.send('SELECT', '0');
    assert.equal(text(await c.send('GET', 'm')), '$-1\r\n');
  } finally { await ctx.close(); }
});

/* --------------------------------------------------------------- FLUSH */

test('FLUSHDB is scoped to the selected DB; FLUSHALL clears every DB', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SET', 'k0', '0');
    await c.send('SELECT', '1');
    await c.send('SET', 'k1', '1');
    await c.send('SELECT', '2');
    await c.send('SET', 'k2', '2');

    await c.send('SELECT', '1');
    assert.equal(text(await c.send('FLUSHDB')), '+OK\r\n');
    assert.equal(text(await c.send('DBSIZE')), ':0\r\n');
    await c.send('SELECT', '0');
    assert.equal(text(await c.send('DBSIZE')), ':1\r\n');
    await c.send('SELECT', '2');
    assert.equal(text(await c.send('DBSIZE')), ':1\r\n');

    assert.equal(text(await c.send('FLUSHDB', 'ASYNC')), '+OK\r\n');
    assert.equal(text(await c.send('DBSIZE')), ':0\r\n');
    assert.equal(text(await c.send('FLUSHDB', 'SYNC')), '+OK\r\n');
    assert.equal(text(await c.send('FLUSHDB', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('FLUSHDB', 'ASYNC', 'extra')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('FLUSHALL', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('FLUSHALL', 'ASYNC', 'extra')), '-ERR syntax error\r\n');

    await c.send('SELECT', '0');
    assert.equal(text(await c.send('DBSIZE')), ':1\r\n');
    assert.equal(text(await c.send('FLUSHALL', 'ASYNC')), '+OK\r\n');
    await c.send('SELECT', '0');
    assert.equal(text(await c.send('DBSIZE')), ':0\r\n');
  } finally { await ctx.close(); }
});

test('FLUSHDB and FLUSHALL invalidate WATCH only in the affected DB', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'w', '1');
    await c.send('WATCH', 'w');
    await other.send('SELECT', '1');
    await other.send('FLUSHDB'); // other DB: must not abort
    await c.send('MULTI');
    await c.send('SET', 'ok', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');

    await c.send('WATCH', 'w');
    await other.send('SELECT', '0');
    await other.send('FLUSHDB'); // same DB: aborts
    await c.send('MULTI');
    await c.send('SET', 'nope', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    await c.send('SET', 'w', '1');
    await c.send('WATCH', 'w');
    await other.send('FLUSHALL');
    await c.send('MULTI');
    await c.send('SET', 'nope2', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    // a watched key that does not exist at flush time is not signalled (matches redis-server)
    await c.send('WATCH', 'ghost');
    await other.send('FLUSHALL');
    await c.send('MULTI');
    await c.send('SET', 'ok2', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');
  } finally { await ctx.close(); }
});

/* ---------------------------------------------------------- KEYS/RANDOM */

test('KEYS uses redis globs per DB; RANDOMKEY handles empty, single and many keys', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('KEYS', '*')), '*0\r\n');
    assert.equal(text(await c.send('RANDOMKEY')), '$-1\r\n');
    await c.send('SET', 'k1', 'a');
    assert.equal(text(await c.send('RANDOMKEY')), '$2\r\nk1\r\n');
    await c.send('SET', 'k2', 'b');
    await c.send('SET', 'other', 'c');
    assert.equal(text(await c.send('KEYS', 'k1')), '*1\r\n$2\r\nk1\r\n');
    assert.equal(text(await c.send('KEYS', 'k?')), '*2\r\n$2\r\nk1\r\n$2\r\nk2\r\n');
    assert.equal(text(await c.send('KEYS', 'k[1]')), '*1\r\n$2\r\nk1\r\n');
    assert.equal(text(await c.send('KEYS', 'k[^1]')), '*1\r\n$2\r\nk2\r\n');
    assert.equal(text(await c.send('KEYS', '*1')), '*1\r\n$2\r\nk1\r\n');
    assert.equal(text(await c.send('KEYS', 'nope*')), '*0\r\n');
    const rnd = text(await c.send('RANDOMKEY'));
    assert.ok(['$2\r\nk1\r\n', '$2\r\nk2\r\n', '$5\r\nother\r\n'].includes(rnd));
    await c.send('SELECT', '1');
    assert.equal(text(await c.send('KEYS', '*')), '*0\r\n');
    assert.equal(text(await c.send('RANDOMKEY')), '$-1\r\n');
  } finally { await ctx.close(); }
});

/* ----------------------------------------------------------- MOVE / COPY */

test('MOVE transfers a key (any type, TTL kept), refuses occupied targets and same DB', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SET', 'a', '1');
    await c.send('SET', 'b', '2');
    assert.equal(text(await c.send('MOVE', 'a', '0')), '-ERR source and destination objects are the same\r\n');
    assert.equal(text(await c.send('MOVE', 'a', '16')), '-ERR DB index is out of range\r\n');
    assert.equal(text(await c.send('MOVE', 'a', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('MOVE', 'a', '1')), ':1\r\n');
    assert.equal(text(await c.send('EXISTS', 'a')), ':0\r\n');
    assert.equal(text(await c.send('MOVE', 'a', '2')), ':0\r\n');

    await c.send('SELECT', '1');
    assert.equal(text(await c.send('GET', 'a')), '$1\r\n1\r\n');
    await c.send('SET', 'b', '9');
    await c.send('SELECT', '0');
    assert.equal(text(await c.send('MOVE', 'b', '1')), ':0\r\n'); // target occupied
    assert.equal(text(await c.send('GET', 'b')), '$1\r\n2\r\n');

    await c.send('SELECT', '1');
    assert.equal(text(await c.send('GET', 'b')), '$1\r\n9\r\n');
    await c.send('SELECT', '0');
    await c.send('SET', 'ttl', 'v', 'EX', '100');
    assert.equal(text(await c.send('MOVE', 'ttl', '1')), ':1\r\n');
    await c.send('SELECT', '1');
    assert.equal(text(await c.send('TTL', 'ttl')), ':100\r\n');
    await c.send('SELECT', '0');
    assert.equal(text(await c.send('MOVE', 'missing', '1')), ':0\r\n');

    await c.send('HSET', 'h', 'f', '1');
    assert.equal(text(await c.send('MOVE', 'h', '16')), '-ERR DB index is out of range\r\n');
    assert.equal(text(await c.send('MOVE', 'h', '2')), ':1\r\n');
    await c.send('SELECT', '2');
    assert.equal(text(await c.send('HGET', 'h', 'f')), '$1\r\n1\r\n');
  } finally { await ctx.close(); }
});

test('COPY across DBs with/without REPLACE, deep-copies values, keeps TTL', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SET', 'src', 'v');
    assert.equal(text(await c.send('COPY', 'src', 'dst')), ':1\r\n');
    assert.equal(text(await c.send('GET', 'dst')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'dst')), ':0\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'dst', 'REPLACE')), ':1\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'src')), '-ERR source and destination objects are the same\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'src', 'REPLACE')), '-ERR source and destination objects are the same\r\n');
    assert.equal(text(await c.send('COPY', 'missing', 'dst2')), ':0\r\n');

    assert.equal(text(await c.send('COPY', 'src', 'dstdb', 'DB', '1')), ':1\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'dstdb', 'DB', '1')), ':0\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'dstdb', 'DB', '1', 'REPLACE')), ':1\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'dstdb', 'DB', '16')), '-ERR DB index is out of range\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'dstdb', 'DB', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'dst', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'dst', 'REPLACE', 'extra')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('COPY')), "-ERR wrong number of arguments for 'copy' command\r\n");
    assert.equal(text(await c.send('COPY', 'src')), "-ERR wrong number of arguments for 'copy' command\r\n");

    await c.send('SET', 'ttl2', 'v', 'EX', '100');
    assert.equal(text(await c.send('COPY', 'ttl2', 'tcopy')), ':1\r\n');
    assert.equal(text(await c.send('TTL', 'tcopy')), ':100\r\n');

    await c.send('HSET', 'h', 'f', '1', 'g', '2');
    await c.send('RPUSH', 'list', 'a', 'b');
    await c.send('ZADD', 'zs', '1', 'm');
    assert.equal(text(await c.send('COPY', 'h', 'hcopy')), ':1\r\n');
    assert.equal(text(await c.send('COPY', 'list', 'listcopy')), ':1\r\n');
    assert.equal(text(await c.send('COPY', 'zs', 'zscopy')), ':1\r\n');
    await c.send('HSET', 'h', 'f', '99');
    await c.send('RPUSH', 'list', 'c');
    await c.send('ZADD', 'zs', '5', 'm');
    assert.equal(text(await c.send('HGET', 'hcopy', 'f')), '$1\r\n1\r\n');
    assert.equal(text(await c.send('LRANGE', 'listcopy', '0', '-1')), '*2\r\n$1\r\na\r\n$1\r\nb\r\n');
    assert.equal(text(await c.send('ZSCORE', 'zscopy', 'm')), '$1\r\n1\r\n');

    await c.send('SELECT', '1');
    assert.equal(text(await c.send('GET', 'dstdb')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('TTL', 'dstdb')), ':-1\r\n');
    assert.equal(text(await c.send('COPY', 'src', 'c0', 'DB', '0')), ':0\r\n'); // db1 has no src
    assert.equal(text(await c.send('COPY', 'dstdb', 'c0', 'DB', '0')), ':1\r\n');
    await c.send('SELECT', '0');
    assert.equal(text(await c.send('GET', 'c0')), '$1\r\nv\r\n');
  } finally { await ctx.close(); }
});

/* --------------------------------------------------------- CLIENT / RESET */

test('CLIENT SETNAME/GETNAME validates names and arity', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('CLIENT', 'GETNAME')), '$-1\r\n');
    assert.equal(text(await c.send('CLIENT', 'SETNAME', 'myconn')), '+OK\r\n');
    assert.equal(text(await c.send('CLIENT', 'GETNAME')), '$6\r\nmyconn\r\n');
    assert.equal(text(await c.send('CLIENT', 'SETNAME', 'my conn')), '-ERR Client names cannot contain spaces, newlines or special characters.\r\n');
    assert.equal(text(await c.send('CLIENT', 'GETNAME')), '$6\r\nmyconn\r\n');
    assert.equal(text(await c.send('CLIENT', 'SETNAME', 'tab\tx')), '-ERR Client names cannot contain spaces, newlines or special characters.\r\n');
    assert.equal(text(await c.send('CLIENT', 'SETNAME', 'high\x7f')), '-ERR Client names cannot contain spaces, newlines or special characters.\r\n');
    assert.equal(text(await c.send('CLIENT', 'SETNAME', 'ok-1_a')), '+OK\r\n');
    assert.equal(text(await c.send('CLIENT', 'GETNAME')), '$6\r\nok-1_a\r\n');
    assert.equal(text(await c.send('CLIENT', 'SETNAME', '')), '+OK\r\n');
    assert.equal(text(await c.send('CLIENT', 'GETNAME')), '$-1\r\n');
    assert.equal(text(await c.send('CLIENT', 'SETNAME')), "-ERR wrong number of arguments for 'client|setname' command\r\n");
    assert.equal(text(await c.send('CLIENT', 'GETNAME', 'x')), "-ERR wrong number of arguments for 'client|getname' command\r\n");
    assert.equal(text(await c.send('CLIENT', 'ID', 'x')), "-ERR wrong number of arguments for 'client|id' command\r\n");
    assert.equal(text(await c.send('CLIENT', 'SETINFO', 'LIB-NAME', 'x')), '+OK\r\n');
    assert.equal(text(await c.send('CLIENT', 'SETINFO', 'LIB-NAME')), "-ERR wrong number of arguments for 'client|setinfo' command\r\n");
  } finally { await ctx.close(); }
});

test('RESET clears name, DB selection, MULTI, WATCH, subscriptions and RESP3 protocol', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('CLIENT', 'SETNAME', 'named');
    await c.send('SELECT', '1');
    await c.send('SET', 'greet', 'hi');
    await c.send('MULTI');
    assert.equal(text(await c.send('SET', 'pending', '1')), '+QUEUED\r\n');
    assert.equal(text(await c.send('RESET')), '+RESET\r\n');
    assert.equal(text(await c.send('EXEC')), '-ERR EXEC without MULTI\r\n');
    assert.equal(text(await c.send('CLIENT', 'GETNAME')), '$-1\r\n');
    assert.equal(text(await c.send('DBSIZE')), ':0\r\n'); // back on DB 0
    assert.equal(text(await c.send('GET', 'greet')), '$-1\r\n');
    assert.equal(text(await c.send('GET', 'pending')), '$-1\r\n');
    await c.send('SELECT', '1');
    assert.equal(text(await c.send('GET', 'greet')), '$2\r\nhi\r\n');
    await c.send('SELECT', '0');

    // RESP3 -> RESET -> RESP2 framing
    await c.send('HELLO', '3');
    assert.equal(text(await c.send('GET', 'missing')), '_\r\n');
    await c.send('CLIENT', 'SETNAME', 'zz');
    assert.equal(text(await c.send('RESET')), '+RESET\r\n');
    assert.equal(text(await c.send('GET', 'missing')), '$-1\r\n');
    assert.equal(text(await c.send('CLIENT', 'GETNAME')), '$-1\r\n');

    // WATCH cleared
    await c.send('SET', 'w', '1');
    await c.send('WATCH', 'w');
    await other.send('SET', 'w', '2');
    assert.equal(text(await c.send('RESET')), '+RESET\r\n');
    await c.send('MULTI');
    await c.send('SET', 'ok', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');

    // subscription cleared (RESP2): RESET allowed while subscribed
    await c.send('SUBSCRIBE', 'ch');
    assert.equal(text(await c.send('RESET')), '+RESET\r\n');
    assert.equal(text(await other.send('PUBLISH', 'ch', 'x')), ':0\r\n');
    assert.equal(text(await c.send('PING')), '+PONG\r\n');
  } finally { await ctx.close(); }
});

test('WATCH is scoped to the DB where it was issued', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'k', '1');
    await c.send('WATCH', 'k');
    await other.send('SELECT', '1');
    await other.send('SET', 'k', 'other-db'); // different DB: no abort
    await c.send('SELECT', '1');
    await c.send('MULTI');
    await c.send('SET', 'x', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');

    await c.send('SELECT', '0');
    await c.send('WATCH', 'k');
    await other.send('SELECT', '0');
    await other.send('SET', 'k', '2');
    await c.send('MULTI');
    await c.send('SET', 'y', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');
  } finally { await ctx.close(); }
});
