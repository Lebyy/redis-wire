import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';
import { formatScore } from '../src/commands.js';

/* --------------------------------------------------------- score format */

test('formatScore matches redis-server 8.12.2 on the probed thresholds', () => {
  assert.equal(formatScore(1), '1');
  assert.equal(formatScore(1.5), '1.5');
  assert.equal(formatScore(-0), '0');
  assert.equal(formatScore(1e15), '1000000000000000');
  assert.equal(formatScore(1e18), '1000000000000000000');
  assert.equal(formatScore(1e20), '1e+20');
  assert.equal(formatScore(1e-6), '0.000001');
  assert.equal(formatScore(1e-7), '1e-7');
  assert.equal(formatScore(0.30000000000000004), '0.30000000000000004');
  assert.equal(formatScore(Infinity), 'inf');
  assert.equal(formatScore(-Infinity), '-inf');
});

/* ---------------------------------------------------------------- ZADD */

test('ZADD: added/changed counts, NX/XX/GT/LT and CH', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('ZADD', 'z', '1', 'a', '2', 'b', '3', 'c')), ':3\r\n');
    assert.equal(text(await c.send('ZADD', 'z', '1', 'a')), ':0\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'CH', '5', 'a')), ':1\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'CH', '5', 'a')), ':0\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'a')), '$1\r\n5\r\n');

    assert.equal(text(await c.send('ZADD', 'z', 'NX', '9', 'a', '4', 'd')), ':1\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'a')), '$1\r\n5\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'd')), '$1\r\n4\r\n');

    assert.equal(text(await c.send('ZADD', 'z', 'XX', '7', 'd', '8', 'e')), ':0\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'd')), '$1\r\n7\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'e')), '$-1\r\n');

    assert.equal(text(await c.send('ZADD', 'z', 'GT', '6', 'a')), ':0\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'a')), '$1\r\n6\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'GT', '10', 'a')), ':0\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'a')), '$2\r\n10\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'LT', '1', 'a')), ':0\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'a')), '$1\r\n1\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'LT', '20', 'a')), ':0\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'a')), '$1\r\n1\r\n');

    // GT/LT never block new members; XX does
    assert.equal(text(await c.send('ZADD', 'z', 'GT', 'new', '3', 'n1')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'GT', '3', 'n1')), ':1\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'n1')), '$1\r\n3\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'GT', 'CH', '10', 'a')), ':1\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'GT', 'CH', '5', 'a')), ':0\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'XX', 'GT', '20', 'a', '5', 'newb')), ':0\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'a')), '$2\r\n20\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'newb')), '$-1\r\n');
  } finally { await ctx.close(); }
});

test('ZADD: INCR forms, flag incompatibilities and parse errors', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'z', '5', 'a');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', '2', 'a')), '$1\r\n7\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', 'NX', '2', 'a')), '$-1\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', 'XX', '2', 'missingm')), '$-1\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', 'NX', '2', 'fresh')), '$1\r\n2\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', 'GT', '-1', 'a')), '$-1\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', 'GT', '1', 'a')), '$1\r\n8\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', 'LT', '1', 'a')), '$-1\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', 'LT', '-1', 'a')), '$1\r\n7\r\n');

    assert.equal(text(await c.send('ZADD', 'z', 'INCR', '2', 'a', '3', 'b')), '-ERR INCR option supports a single increment-element pair\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'NX', 'XX', '1', 'x')), '-ERR XX and NX options at the same time are not compatible\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'NX', 'GT', '1', 'x')), '-ERR GT, LT, and/or NX options at the same time are not compatible\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'GT', 'LT', '1', 'x')), '-ERR GT, LT, and/or NX options at the same time are not compatible\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'abc', 'a')), '-ERR value is not a valid float\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'nan', 'a')), '-ERR value is not a valid float\r\n');
    assert.equal(text(await c.send('ZADD', 'z', '1', 'a', '2')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZADD', 'z')), "-ERR wrong number of arguments for 'zadd' command\r\n");

    await c.send('ZADD', 'z', 'inf', 'i1');
    assert.equal(text(await c.send('ZSCORE', 'z', 'i1')), '$3\r\ninf\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', 'inf', 'i1')), '$3\r\ninf\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', '-inf', 'i1')), '-ERR resulting score is not a number (NaN)\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'i1')), '$3\r\ninf\r\n');

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZADD', 'str', '1', 'm')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

/* ------------------------------------------------------- ordering/ranges */

test('ties are ordered bytewise by member; ZRANK/ZREVRANK and ZCOUNT follow', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 't', '1', 'b', '1', 'a', '1', 'c', '2', 'd');
    assert.equal(text(await c.send('ZRANGE', 't', '0', '-1')), '*4\r\n$1\r\na\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\nd\r\n');
    assert.equal(text(await c.send('ZRANK', 't', 'b')), ':1\r\n');
    assert.equal(text(await c.send('ZREVRANK', 't', 'b')), ':2\r\n');
    assert.equal(text(await c.send('ZRANK', 't', 'missing')), '$-1\r\n');
    assert.equal(text(await c.send('ZRANK', 't', 'b', 'WITHSCORE')), '*2\r\n:1\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('ZRANK', 't', 'missing', 'WITHSCORE')), '*-1\r\n');
    assert.equal(text(await c.send('ZREVRANK', 't', 'd', 'WITHSCORE')), '*2\r\n:0\r\n$1\r\n2\r\n');
    assert.equal(text(await c.send('ZRANK', 't', 'b', 'extra')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANK', 't', 'b', 'WITHSCORE', 'extra')), "-ERR wrong number of arguments for 'zrank' command\r\n");

    assert.equal(text(await c.send('ZCOUNT', 't', '1', '1')), ':3\r\n');
    assert.equal(text(await c.send('ZCOUNT', 't', '(1', '2')), ':1\r\n');
    assert.equal(text(await c.send('ZCOUNT', 't', '-inf', '+inf')), ':4\r\n');
    assert.equal(text(await c.send('ZCOUNT', 't', '3', '2')), ':0\r\n');
    assert.equal(text(await c.send('ZCOUNT', 't', 'bad', '4')), '-ERR min or max is not a float\r\n');
    assert.equal(text(await c.send('ZCOUNT', 'missing', '0', '1')), ':0\r\n');
  } finally { await ctx.close(); }
});

test('ZRANGE index form, REV, BYSCORE, BYLEX and LIMIT', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'r', '1', 'a', '2', 'b', '3', 'c', '4', 'd', '5', 'e');
    assert.equal(text(await c.send('ZRANGE', 'r', '1', '3')), '*3\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\nd\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '-2', '-1')), '*2\r\n$1\r\nd\r\n$1\r\ne\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '5', '9')), '*0\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '3', '1')), '*0\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '0', '-1', 'WITHSCORES')), '*10\r\n$1\r\na\r\n$1\r\n1\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\nc\r\n$1\r\n3\r\n$1\r\nd\r\n$1\r\n4\r\n$1\r\ne\r\n$1\r\n5\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '1', '2', 'REV')), '*2\r\n$1\r\nd\r\n$1\r\nc\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '1', '2', 'REV', 'WITHSCORES')), '*4\r\n$1\r\nd\r\n$1\r\n4\r\n$1\r\nc\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '2', '4', 'BYSCORE')), '*3\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\nd\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '(2', '4', 'BYSCORE')), '*2\r\n$1\r\nc\r\n$1\r\nd\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '5', '2', 'BYSCORE', 'REV')), '*4\r\n$1\r\ne\r\n$1\r\nd\r\n$1\r\nc\r\n$1\r\nb\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '-inf', '+inf', 'BYSCORE', 'LIMIT', '1', '2')), '*2\r\n$1\r\nb\r\n$1\r\nc\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '-inf', '+inf', 'BYSCORE', 'LIMIT', '1', '2', 'WITHSCORES')), '*4\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\nc\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '+inf', '-inf', 'BYSCORE', 'REV', 'LIMIT', '0', '2')), '*2\r\n$1\r\ne\r\n$1\r\nd\r\n');

    assert.equal(text(await c.send('ZRANGE', 'r', '0', '-1', 'LIMIT', '1', '2')), '-ERR syntax error, LIMIT is only supported in combination with either BYSCORE or BYLEX\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', 'bad', '4', 'BYSCORE')), '-ERR min or max is not a float\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '1', '2', 'BYSCORE', 'BYLEX')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '0', '-1', 'LIMIT', 'abc', '2', 'BYSCORE')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '-inf', '+inf', 'BYSCORE', 'LIMIT', '1')), '-ERR syntax error\r\n');

    await c.send('ZADD', 'lx', '0', 'a', '0', 'b', '0', 'c', '0', 'd');
    assert.equal(text(await c.send('ZRANGE', 'lx', '[b', '[c', 'BYLEX')), '*2\r\n$1\r\nb\r\n$1\r\nc\r\n');
    assert.equal(text(await c.send('ZRANGE', 'lx', '(b', '+', 'BYLEX')), '*2\r\n$1\r\nc\r\n$1\r\nd\r\n');
    assert.equal(text(await c.send('ZRANGE', 'lx', '-', '(c', 'BYLEX')), '*2\r\n$1\r\na\r\n$1\r\nb\r\n');
    assert.equal(text(await c.send('ZRANGE', 'lx', '[d', '[a', 'BYLEX', 'REV')), '*4\r\n$1\r\nd\r\n$1\r\nc\r\n$1\r\nb\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('ZRANGE', 'lx', '-', '+', 'BYLEX', 'LIMIT', '1', '2')), '*2\r\n$1\r\nb\r\n$1\r\nc\r\n');
    assert.equal(text(await c.send('ZRANGE', 'lx', 'badrange', '+', 'BYLEX')), '-ERR min or max not valid string range item\r\n');
    assert.equal(text(await c.send('ZRANGE', 'lx', '[b', '[c', 'BYSCORE')), '-ERR min or max is not a float\r\n');
    assert.equal(text(await c.send('ZRANGE', 'missing', 'bad', '4', 'BYSCORE')), '-ERR min or max is not a float\r\n');
    assert.equal(text(await c.send('ZRANGE', 'missing', '0', '-1')), '*0\r\n');
  } finally { await ctx.close(); }
});

/* ----------------------------------------------- RESP3 + zset lifecycle */

test('RESP3: scores are doubles, WITHSCORES uses nested pairs, nil is the null frame', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'z', '1', 'a', '2', 'b', '3', 'c');
    await c.send('HELLO', '3');
    assert.equal(text(await c.send('ZSCORE', 'z', 'b')), ',2\r\n');
    assert.equal(text(await c.send('ZSCORE', 'z', 'missing')), '_\r\n');
    assert.equal(text(await c.send('ZINCRBY', 'z', '1', 'a')), ',2\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', '1', 'a')), ',3\r\n');
    assert.equal(text(await c.send('ZADD', 'z', 'INCR', 'NX', '1', 'a')), '_\r\n');
    assert.equal(text(await c.send('ZRANK', 'z', 'a', 'WITHSCORE')), '*2\r\n:1\r\n,3\r\n');
    assert.equal(text(await c.send('ZRANK', 'z', 'missing', 'WITHSCORE')), '_\r\n');
    assert.equal(text(await c.send('ZRANGE', 'z', '0', '-1', 'WITHSCORES')), '*3\r\n*2\r\n$1\r\nb\r\n,2\r\n*2\r\n$1\r\na\r\n,3\r\n*2\r\n$1\r\nc\r\n,3\r\n');
    assert.equal(text(await c.send('ZSCAN', 'z', '0')), '*2\r\n$1\r\n0\r\n*6\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\na\r\n$1\r\n3\r\n$1\r\nc\r\n$1\r\n3\r\n');
  } finally { await ctx.close(); }
});

test('ZREM counts and removes the key when empty; ZINCRBY creates and validates', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'r', '1', 'a', '2', 'b', '3', 'c');
    assert.equal(text(await c.send('ZREM', 'r', 'a', 'b', 'nope')), ':2\r\n');
    assert.equal(text(await c.send('ZREM', 'r')), "-ERR wrong number of arguments for 'zrem' command\r\n");
    assert.equal(text(await c.send('ZREM', 'r', 'c')), ':1\r\n');
    assert.equal(text(await c.send('EXISTS', 'r')), ':0\r\n');

    assert.equal(text(await c.send('ZINCRBY', 'r', '2.5', 'newmem')), '$3\r\n2.5\r\n');
    assert.equal(text(await c.send('ZSCORE', 'r', 'newmem')), '$3\r\n2.5\r\n');
    assert.equal(text(await c.send('ZINCRBY', 'r', 'abc', 'newmem')), '-ERR value is not a valid float\r\n');
    assert.equal(text(await c.send('ZINCRBY', 'r', 'inf', 'big')), '$3\r\ninf\r\n');
    assert.equal(text(await c.send('ZINCRBY', 'r', '-inf', 'big')), '-ERR resulting score is not a number (NaN)\r\n');

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZINCRBY', 'str', '1', 'm')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('ZSCORE', 'str', 'm')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('ZCARD', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('ZRANGE', 'str', '0', '-1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');

    await c.send('ZADD', 'ttl', '1', 'm');
    await c.send('EXPIRE', 'ttl', '100');
    await c.send('ZINCRBY', 'ttl', '1', 'm');
    assert.equal(text(await c.send('TTL', 'ttl')), ':100\r\n');
    assert.equal(text(await c.send('ZSCORE', 'ttl', 'm')), '$1\r\n2\r\n');
  } finally { await ctx.close(); }
});

test('ZSCAN: small sets are whole, MATCH filters members, large sets page', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'zs', '3', 'c', '1', 'a', '2', 'b');
    assert.equal(text(await c.send('ZSCAN', 'zs', '0')), '*2\r\n$1\r\n0\r\n*6\r\n$1\r\na\r\n$1\r\n1\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\nc\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('ZSCAN', 'zs', '0', 'COUNT', '1')), '*2\r\n$1\r\n0\r\n*6\r\n$1\r\na\r\n$1\r\n1\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\nc\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('ZSCAN', 'zs', '0', 'MATCH', 'b*')), '*2\r\n$1\r\n0\r\n*2\r\n$1\r\nb\r\n$1\r\n2\r\n');
    assert.equal(text(await c.send('ZSCAN', 'missing', '0')), '*2\r\n$1\r\n0\r\n*0\r\n');
    assert.equal(text(await c.send('ZSCAN', 'zs', 'abc')), '-ERR invalid cursor\r\n');
    assert.equal(text(await c.send('ZSCAN', 'zs', '0', 'COUNT', '0')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZSCAN', 'zs', '0', 'TYPE', 'x')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZSCAN', 'zs', '0', 'NOVALUES')), '-ERR NOVALUES option can only be used in HSCAN\r\n');
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZSCAN', 'str', '0')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');

    const args = [];
    for (let i = 0; i < 200; i++) args.push(String(i), `m${i}`);
    await c.send('ZADD', 'big', ...args);
    const seen = [];
    let cursor = '0';
    let rounds = 0;
    do {
      const frame = await c.send('ZSCAN', 'big', cursor, 'COUNT', '50');
      const [next, flat] = frame.value;
      const values = flat.value.map((x) => x.value);
      for (let i = 0; i < values.length; i += 2) seen.push(values[i]);
      cursor = next.value;
      rounds += 1;
    } while (cursor !== '0' && rounds < 10);
    assert.equal(cursor, '0');
    assert.equal(rounds, 4);
    assert.equal(seen.length, 200);
    assert.equal(new Set(seen).size, 200);
  } finally { await ctx.close(); }
});

test('ZADD writes invalidate WATCH; a no-op ZADD does not', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('ZADD', 'k', '5', 'a');
    await c.send('ZADD', 'k', '1', 'b');
    await c.send('WATCH', 'k');
    await other.send('ZADD', 'k', 'GT', '1', 'a'); // no change (5 > 1)
    await c.send('MULTI');
    await c.send('SET', 'ok', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');

    await c.send('WATCH', 'k');
    await other.send('ZADD', 'k', '10', 'a');
    await c.send('MULTI');
    await c.send('SET', 'nope', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');
    assert.equal(text(await c.send('GET', 'nope')), '$-1\r\n');
  } finally { await ctx.close(); }
});
