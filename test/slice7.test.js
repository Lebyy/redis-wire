import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';

/* ------------------------------------------------------------ strings */

test('GETDEL returns and deletes; GETEX reads with optional TTL changes', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SET', 'k', 'v');
    assert.equal(text(await c.send('GETDEL', 'k')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('EXISTS', 'k')), ':0\r\n');
    assert.equal(text(await c.send('GETDEL', 'missing')), '$-1\r\n');
    assert.equal(text(await c.send('GETDEL')), "-ERR wrong number of arguments for 'getdel' command\r\n");

    await c.send('SET', 'k', 'v');
    await c.send('EXPIRE', 'k', '100');
    assert.equal(text(await c.send('GETEX', 'k')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('TTL', 'k')), ':100\r\n'); // no option: TTL untouched
    assert.equal(text(await c.send('GETEX', 'k', 'EX', '50')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('TTL', 'k')), ':50\r\n');
    assert.equal(text(await c.send('GETEX', 'k', 'PERSIST')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('TTL', 'k')), ':-1\r\n');
    assert.equal(text(await c.send('GETEX', 'k', 'PERSIST')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('GETEX', 'missing')), '$-1\r\n');
    assert.equal(text(await c.send('GETEX', 'k', 'EX', '0')), "-ERR invalid expire time in 'getex' command\r\n");
    assert.equal(text(await c.send('GETEX', 'k', 'EX', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('GETEX', 'k', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('GETEX', 'k', 'EX', '10', 'PX', '10')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('GETEX', 'k', 'EX', '100', 'PERSIST')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('GETEX', 'k', 'EX')), '-ERR syntax error\r\n');

    await c.send('HELLO', '3');
    assert.equal(text(await c.send('GETEX', 'missing')), '_\r\n');
    assert.equal(text(await c.send('GETDEL', 'missing')), '_\r\n');
    assert.equal(text(await c.send('GETEX', 'k')), '$1\r\nv\r\n');
    await c.send('HELLO', '2');
    await c.send('HSET', 'h', 'f', '1');
    assert.equal(text(await c.send('GETDEL', 'h')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('GETEX', 'h')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('GETEX EXAT/PXAT delete expired keys after returning the value', async () => {
  let now = 5_000_000;
  const ctx = await start({ now: () => now });
  const c = await ctx.client();
  try {
    await c.send('SET', 'k', 'v');
    assert.equal(text(await c.send('GETEX', 'k', 'EXAT', '6000')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('EXPIRETIME', 'k')), ':6000\r\n');
    assert.equal(text(await c.send('GETEX', 'k', 'PXAT', '1000')), '$1\r\nv\r\n'); // in the past
    assert.equal(text(await c.send('EXISTS', 'k')), ':0\r\n');
    // TTL-preserving GETEX leaves original TTL
    await c.send('SET', 'j', 'v', 'EX', '100');
    await c.send('GETEX', 'j');
    assert.equal(text(await c.send('TTL', 'j')), ':100\r\n');
  } finally { await ctx.close(); }
});

test('SETRANGE pads with NULs and extends; GETRANGE slices; MSETNX is all-or-nothing', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('SETRANGE', 'sr', '5', 'hello')), ':10\r\n');
    assert.equal(text(await c.send('STRLEN', 'sr')), ':10\r\n');
    assert.equal(text(await c.send('GETRANGE', 'sr', '0', '-1')), '$10\r\n\u0000\u0000\u0000\u0000\u0000hello\r\n');
    assert.equal(text(await c.send('SETRANGE', 'sr', '0', 'HE')), ':10\r\n');
    assert.equal(text(await c.send('GET', 'sr')), '$10\r\nHE\u0000\u0000\u0000hello\r\n');
    assert.equal(text(await c.send('SETRANGE', 'sr', '-1', 'x')), '-ERR offset is out of range\r\n');
    assert.equal(text(await c.send('SETRANGE', 'sr', 'abc', 'x')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('SETRANGE', 'newkey', '0', '')), ':0\r\n');
    assert.equal(text(await c.send('EXISTS', 'newkey')), ':0\r\n');
    assert.equal(text(await c.send('SETRANGE', 'sr', '0', '')), ':10\r\n');
    assert.equal(text(await c.send('GETRANGE', 'sr', '1', '3')), '$3\r\nE\u0000\u0000\r\n');
    assert.equal(text(await c.send('GETRANGE', 'sr', '-3', '-1')), '$3\r\nllo\r\n');
    assert.equal(text(await c.send('GETRANGE', 'sr', '100', '200')), '$0\r\n\r\n');
    assert.equal(text(await c.send('GETRANGE', 'sr', '3', '1')), '$0\r\n\r\n');
    assert.equal(text(await c.send('GETRANGE', 'missing', '0', '-1')), '$0\r\n\r\n');
    assert.equal(text(await c.send('GETRANGE', 'sr', 'a', 'b')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('GETRANGE', 'sr', '0', '-1', 'extra')), "-ERR wrong number of arguments for 'getrange' command\r\n");

    assert.equal(text(await c.send('MSETNX', 'm1', '1', 'm2', '2')), ':1\r\n');
    assert.equal(text(await c.send('MSETNX', 'm2', '9', 'm3', '3')), ':0\r\n');
    assert.equal(text(await c.send('GET', 'm3')), '$-1\r\n');
    assert.equal(text(await c.send('GET', 'm2')), '$1\r\n2\r\n');
    assert.equal(text(await c.send('MSETNX', 'm4', '4', 'm5')), "-ERR wrong number of arguments for 'msetnx' command\r\n");
    assert.equal(text(await c.send('MSETNX', 'm4')), "-ERR wrong number of arguments for 'msetnx' command\r\n");
    await c.send('HSET', 'h', 'f', '1');
    assert.equal(text(await c.send('SETRANGE', 'h', '0', 'x')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('GETRANGE', 'h', '0', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

/* -------------------------------------------------------------- lists */

test('LTRIM slices and deletes emptied keys; LINSERT inserts beside a pivot', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('RPUSH', 'l', 'a', 'b', 'c', 'd', 'e');
    assert.equal(text(await c.send('LTRIM', 'l', '1', '3')), '+OK\r\n');
    assert.equal(text(await c.send('LRANGE', 'l', '0', '-1')), '*3\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\nd\r\n');
    assert.equal(text(await c.send('LTRIM', 'l', '5', '10')), '+OK\r\n');
    assert.equal(text(await c.send('EXISTS', 'l')), ':0\r\n');
    assert.equal(text(await c.send('LTRIM', 'missing', '0', '1')), '+OK\r\n');
    await c.send('RPUSH', 'l', 'a', 'b', 'c');
    assert.equal(text(await c.send('LTRIM', 'l', 'a', 'b')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('LTRIM', 'l', '0')), "-ERR wrong number of arguments for 'ltrim' command\r\n");
    assert.equal(text(await c.send('LTRIM', 'l', '-100', '100')), '+OK\r\n');
    assert.equal(text(await c.send('LRANGE', 'l', '0', '-1')), '*3\r\n$1\r\na\r\n$1\r\nb\r\n$1\r\nc\r\n');

    assert.equal(text(await c.send('LINSERT', 'l', 'BEFORE', 'b', 'x')), ':4\r\n');
    assert.equal(text(await c.send('LRANGE', 'l', '0', '-1')), '*4\r\n$1\r\na\r\n$1\r\nx\r\n$1\r\nb\r\n$1\r\nc\r\n');
    assert.equal(text(await c.send('LINSERT', 'l', 'AFTER', 'c', 'y')), ':5\r\n');
    assert.equal(text(await c.send('LINSERT', 'l', 'BEFORE', 'nope', 'z')), ':-1\r\n');
    assert.equal(text(await c.send('LINSERT', 'missing', 'BEFORE', 'a', 'z')), ':0\r\n');
    assert.equal(text(await c.send('LINSERT', 'l', 'SIDEWAYS', 'a', 'z')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('LINSERT', 'l', 'BEFORE', 'a')), "-ERR wrong number of arguments for 'linsert' command\r\n");
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('LINSERT', 'str', 'BEFORE', 'a', 'z')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('LPOS: rank, count, maxlen and error messages', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('RPUSH', 'dup', 'a', 'b', 'a', 'c', 'a');
    assert.equal(text(await c.send('LPOS', 'dup', 'a')), ':0\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'nope')), '$-1\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'RANK', '2')), ':2\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'RANK', '-1')), ':4\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'COUNT', '0')), '*3\r\n:0\r\n:2\r\n:4\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'COUNT', '2')), '*2\r\n:0\r\n:2\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'COUNT', '2', 'RANK', '-1')), '*2\r\n:4\r\n:2\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'MAXLEN', '3', 'COUNT', '0')), '*2\r\n:0\r\n:2\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'nope', 'COUNT', '0')), '*0\r\n');
    assert.equal(text(await c.send('LPOS', 'missing', 'a')), '$-1\r\n');
    assert.equal(text(await c.send('LPOS', 'missing', 'a', 'COUNT', '0')), '*0\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'RANK', '0')), "-ERR RANK can't be zero: use 1 to start from the first match, 2 from the second ... or use negative to start from the end of the list\r\n");
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'COUNT', '-1')), "-ERR COUNT can't be negative\r\n");
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'MAXLEN', '-1')), "-ERR MAXLEN can't be negative\r\n");
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'RANK', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'BOGUS', '1')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('LPOS', 'dup', 'a', 'COUNT', '1', 'extra')), '-ERR syntax error\r\n');
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('LPOS', 'str', 'a')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('LMOVE/RPOPLPUSH rotate, move across keys, and error on wrong types', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('RPUSH', 'src', 'a', 'b', 'c');
    assert.equal(text(await c.send('LMOVE', 'src', 'dst', 'LEFT', 'RIGHT')), '$1\r\na\r\n');
    assert.equal(text(await c.send('LRANGE', 'src', '0', '-1')), '*2\r\n$1\r\nb\r\n$1\r\nc\r\n');
    assert.equal(text(await c.send('LRANGE', 'dst', '0', '-1')), '*1\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('LMOVE', 'src', 'dst', 'RIGHT', 'LEFT')), '$1\r\nc\r\n');
    assert.equal(text(await c.send('LRANGE', 'dst', '0', '-1')), '*2\r\n$1\r\nc\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('LMOVE', 'missing', 'dst', 'LEFT', 'LEFT')), '$-1\r\n');
    assert.equal(text(await c.send('LMOVE', 'src', 'dst', 'LEFT', 'SIDEWAYS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('LMOVE', 'src', 'dst', 'LEFT')), "-ERR wrong number of arguments for 'lmove' command\r\n");

    await c.send('RPUSH', 'same', 'a', 'b', 'c');
    assert.equal(text(await c.send('LMOVE', 'same', 'same', 'LEFT', 'RIGHT')), '$1\r\na\r\n');
    assert.equal(text(await c.send('LRANGE', 'same', '0', '-1')), '*3\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('LMOVE', 'same', 'same', 'RIGHT', 'LEFT')), '$1\r\na\r\n');
    assert.equal(text(await c.send('LRANGE', 'same', '0', '-1')), '*3\r\n$1\r\na\r\n$1\r\nb\r\n$1\r\nc\r\n');

    assert.equal(text(await c.send('RPOPLPUSH', 'src', 'dst')), '$1\r\nb\r\n');
    assert.equal(text(await c.send('EXISTS', 'src')), ':0\r\n');
    assert.equal(text(await c.send('LRANGE', 'dst', '0', '-1')), '*3\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('RPOPLPUSH', 'missing', 'dst')), '$-1\r\n');
    assert.equal(text(await c.send('RPOPLPUSH', 'src')), "-ERR wrong number of arguments for 'rpoplpush' command\r\n");

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('LMOVE', 'str', 'dst', 'LEFT', 'LEFT')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('RPOPLPUSH', 'str', 'dst')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    // wrong-typed destination leaves the source untouched
    await c.send('RPUSH', 'keep', 'x');
    assert.equal(text(await c.send('LMOVE', 'keep', 'str', 'LEFT', 'LEFT')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('LRANGE', 'keep', '0', '-1')), '*1\r\n$1\r\nx\r\n');
  } finally { await ctx.close(); }
});

/* --------------------------------------------------------------- sets */

test('SINTER/SUNION/SDIFF and their STORE variants (ints sorted, dest overwritten/deleted)', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SADD', 's1', '1', '2', '3');
    await c.send('SADD', 's2', '2', '3', '4');
    await c.send('SADD', 's3', 'x', 'y');
    assert.equal(text(await c.send('SINTER', 's1', 's2')), '*2\r\n$1\r\n2\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('SINTER', 's1', 's3')), '*0\r\n');
    assert.equal(text(await c.send('SINTER', 's1', 'missing')), '*0\r\n');
    assert.equal(text(await c.send('SUNION', 's1', 's2')), '*4\r\n$1\r\n1\r\n$1\r\n2\r\n$1\r\n3\r\n$1\r\n4\r\n');
    assert.equal(text(await c.send('SDIFF', 's1', 's2')), '*1\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('SDIFF', 's2', 's1')), '*1\r\n$1\r\n4\r\n');
    assert.equal(text(await c.send('SDIFF', 's1', 'missing')), '*3\r\n$1\r\n1\r\n$1\r\n2\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('SDIFF', 'missing', 's1')), '*0\r\n');

    assert.equal(text(await c.send('SINTERSTORE', 'd', 's1', 's2')), ':2\r\n');
    assert.equal(text(await c.send('SMEMBERS', 'd')), '*2\r\n$1\r\n2\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('SINTERSTORE', 'd', 's1', 'missing')), ':0\r\n');
    assert.equal(text(await c.send('EXISTS', 'd')), ':0\r\n');
    assert.equal(text(await c.send('SUNIONSTORE', 'd', 's1', 's2')), ':4\r\n');
    assert.equal(text(await c.send('SMEMBERS', 'd')), '*4\r\n$1\r\n1\r\n$1\r\n2\r\n$1\r\n3\r\n$1\r\n4\r\n');
    assert.equal(text(await c.send('SDIFFSTORE', 'd', 's1', 's2')), ':1\r\n');
    assert.equal(text(await c.send('SMEMBERS', 'd')), '*1\r\n$1\r\n1\r\n');
    // destination may be a source
    await c.send('SADD', 's4', '2', '9');
    assert.equal(text(await c.send('SINTERSTORE', 's4', 's4', 's1')), ':1\r\n');
    assert.equal(text(await c.send('SMEMBERS', 's4')), '*1\r\n$1\r\n2\r\n');
    assert.equal(text(await c.send('SINTERSTORE')), "-ERR wrong number of arguments for 'sinterstore' command\r\n");
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('SINTER', 's1', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('SUNIONSTORE', 'd', 's1', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');

    await c.send('HELLO', '3');
    assert.equal(text(await c.send('SINTER', 's1', 's2')), '~2\r\n$1\r\n2\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('SINTER', 'missing')), '~0\r\n');
  } finally { await ctx.close(); }
});

test('SMOVE moves/validates; SPOP count and SRANDMEMBER counts with single-member determinism', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SADD', 's5', '2', '9');
    await c.send('SADD', 's1', '1', '2', '3');
    assert.equal(text(await c.send('SMOVE', 's5', 's1', '2')), ':1\r\n');
    assert.equal(text(await c.send('SISMEMBER', 's5', '2')), ':0\r\n');
    assert.equal(text(await c.send('SISMEMBER', 's1', '2')), ':1\r\n');
    assert.equal(text(await c.send('SMOVE', 's5', 's1', 'nope')), ':0\r\n');
    assert.equal(text(await c.send('SMOVE', 'missing', 's1', 'x')), ':0\r\n');
    assert.equal(text(await c.send('SMOVE', 's5', 'newdst', '9')), ':1\r\n');
    assert.equal(text(await c.send('SMEMBERS', 'newdst')), '*1\r\n$1\r\n9\r\n');
    await c.send('SADD', 'same', '1');
    assert.equal(text(await c.send('SMOVE', 'same', 'same', '1')), ':1\r\n');
    assert.equal(text(await c.send('SMOVE', 'same', 'same', '2')), ':0\r\n');
    await c.send('SADD', 'stay', '1');
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('SMOVE', 'stay', 'str', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('SISMEMBER', 'stay', '1')), ':1\r\n');
    assert.equal(text(await c.send('SMOVE', 'str', 's1', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('SMOVE', 's1')), "-ERR wrong number of arguments for 'smove' command\r\n");

    await c.send('SADD', 'one', 'solo');
    assert.equal(text(await c.send('SPOP', 'missing')), '$-1\r\n');
    assert.equal(text(await c.send('SPOP', 'missing', '2')), '*0\r\n');
    assert.equal(text(await c.send('SPOP', 'one', '0')), '*0\r\n');
    assert.equal(text(await c.send('SPOP', 'one')), '$4\r\nsolo\r\n');
    assert.equal(text(await c.send('EXISTS', 'one')), ':0\r\n');
    await c.send('SADD', 'one', 'solo');
    assert.equal(text(await c.send('SPOP', 'one', '5')), '*1\r\n$4\r\nsolo\r\n');
    await c.send('SADD', 'one', 'solo');
    assert.equal(text(await c.send('SPOP', 'one', '-1')), '-ERR value is out of range, must be positive\r\n');
    assert.equal(text(await c.send('SPOP', 'one', 'abc')), '-ERR value is out of range, must be positive\r\n');
    assert.equal(text(await c.send('SPOP', 'one', '1', 'extra')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('SPOP', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');

    assert.equal(text(await c.send('SRANDMEMBER', 'missing')), '$-1\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'missing', '2')), '*0\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'missing', '-2')), '*0\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'one')), '$4\r\nsolo\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'one', '1')), '*1\r\n$4\r\nsolo\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'one', '5')), '*1\r\n$4\r\nsolo\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'one', '-3')), '*3\r\n$4\r\nsolo\r\n$4\r\nsolo\r\n$4\r\nsolo\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'one', '0')), '*0\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'one', '-0')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'one', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'one', '1', 'extra')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('SRANDMEMBER', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');

    await c.send('HELLO', '3');
    assert.equal(text(await c.send('SPOP', 'missing', '2')), '~0\r\n');
    await c.send('SADD', 'z', 'solo');
    assert.equal(text(await c.send('SPOP', 'z', '1')), '~1\r\n$4\r\nsolo\r\n');
    await c.send('SADD', 'z', 'solo');
    assert.equal(text(await c.send('SPOP', 'z', '5')), '~1\r\n$4\r\nsolo\r\n');
    assert.equal(text(await c.send('SPOP', 'z', '0')), '~0\r\n');
    await c.send('SADD', 'r', 'solo');
    assert.equal(text(await c.send('SRANDMEMBER', 'r', '1')), '*1\r\n$4\r\nsolo\r\n');
  } finally { await ctx.close(); }
});

test('SPOP multi-member count returns distinct members drawn from the set', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    for (let round = 0; round < 10; round++) {
      await c.send('DEL', 'm');
      await c.send('SADD', 'm', 'a', 'b', 'c', 'd');
      const removed = await c.send('SPOP', 'm', '2');
      assert.equal(removed.value.length, 2);
      const names = removed.value.map((x) => x.value);
      assert.equal(new Set(names).size, 2);
      assert.ok(names.every((n) => ['a', 'b', 'c', 'd'].includes(n)));
      assert.equal(text(await c.send('SCARD', 'm')), ':2\r\n');
    }
  } finally { await ctx.close(); }
});

/* ------------------------------------------------------------- expiry */

test('EXPIREAT/PEXPIRE/EXPIRETIME/PEXPIRETIME with an injected clock; PERSIST clears TTL', async () => {
  let now = 1_000_000_000_000; // ms
  const ctx = await start({ now: () => now });
  const c = await ctx.client();
  try {
    await c.send('SET', 'k', 'v');
    assert.equal(text(await c.send('EXPIRETIME', 'k')), ':-1\r\n');
    assert.equal(text(await c.send('EXPIRETIME', 'missing')), ':-2\r\n');
    assert.equal(text(await c.send('PEXPIRETIME', 'k')), ':-1\r\n');
    assert.equal(text(await c.send('PEXPIRETIME', 'missing')), ':-2\r\n');

    const at = now / 1000 + 500; // seconds
    assert.equal(text(await c.send('EXPIREAT', 'k', String(at))), ':1\r\n');
    assert.equal(text(await c.send('EXPIRETIME', 'k')), `:${at}\r\n`);
    assert.equal(text(await c.send('PEXPIRETIME', 'k')), `:${at * 1000}\r\n`);
    assert.equal(text(await c.send('TTL', 'k')), ':500\r\n');
    assert.equal(text(await c.send('EXPIREAT', 'k', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('EXPIREAT', 'missing', '2000000000')), ':0\r\n');
    assert.equal(text(await c.send('EXPIREAT', 'k')), "-ERR wrong number of arguments for 'expireat' command\r\n");

    // past deadline deletes immediately
    assert.equal(text(await c.send('EXPIREAT', 'k', '1')), ':1\r\n');
    assert.equal(text(await c.send('EXISTS', 'k')), ':0\r\n');
    await c.send('SET', 'k', 'v');
    assert.equal(text(await c.send('PEXPIRE', 'k', '100000')), ':1\r\n');
    assert.equal(text(await c.send('TTL', 'k')), ':100\r\n');
    assert.equal(text(await c.send('PEXPIRETIME', 'k')), `:${now + 100000}\r\n`);
    assert.equal(text(await c.send('PEXPIRE', 'k', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('PEXPIRE', 'missing', '1000')), ':0\r\n');
    assert.equal(text(await c.send('PEXPIRE', 'k', '-1')), ':1\r\n');
    assert.equal(text(await c.send('EXISTS', 'k')), ':0\r\n');

    await c.send('SET', 'k', 'v');
    await c.send('EXPIRE', 'k', '100');
    assert.equal(text(await c.send('PERSIST', 'k')), ':1\r\n');
    assert.equal(text(await c.send('TTL', 'k')), ':-1\r\n');
    assert.equal(text(await c.send('PERSIST', 'k')), ':0\r\n');
    assert.equal(text(await c.send('PERSIST', 'missing')), ':0\r\n');
    assert.equal(text(await c.send('PERSIST')), "-ERR wrong number of arguments for 'persist' command\r\n");

    // PERSIST works on non-string types and expiry metadata is per type
    await c.send('HSET', 'h', 'f', '1');
    await c.send('EXPIRE', 'h', '50');
    assert.equal(text(await c.send('PERSIST', 'h')), ':1\r\n');
    assert.equal(text(await c.send('TTL', 'h')), ':-1\r\n');

    // expiry commands touch watched keys
    const other = await ctx.client();
    await c.send('WATCH', 'w');
    await other.send('SET', 'w', '1');
    await other.send('EXPIREAT', 'w', String(Math.floor(now / 1000) + 100));
    await c.send('MULTI');
    await c.send('SET', 'z', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    // clock advance past deadline: lazy read sees the key gone
    await c.send('SET', 'late', 'v', 'PX', '100');
    now += 500;
    assert.equal(text(await c.send('GET', 'late')), '$-1\r\n');
    assert.equal(text(await c.send('EXPIRETIME', 'late')), ':-2\r\n');
  } finally { await ctx.close(); }
});

test('GETDEL and LMOVE writes invalidate WATCH', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'k', 'v');
    await c.send('WATCH', 'k');
    await other.send('GETDEL', 'k');
    await c.send('MULTI');
    await c.send('SET', 'a', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    await other.send('RPUSH', 'l', 'x');
    await c.send('WATCH', 'l');
    await other.send('RPOPLPUSH', 'l', 'l2');
    await c.send('MULTI');
    await c.send('SET', 'b', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');
  } finally { await ctx.close(); }
});
