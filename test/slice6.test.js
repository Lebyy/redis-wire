import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';

/* --------------------------------------------------------- ZPOPMIN/MAX */

test('ZPOPMIN/ZPOPMAX pop by score then member order, with counts, and delete empty keys', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'z', '1', 'a', '2', 'b', '3', 'c');
    assert.equal(text(await c.send('ZPOPMIN', 'z')), '*2\r\n$1\r\na\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'z', '2')), '*4\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\nc\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('EXISTS', 'z')), ':0\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'missing')), '*0\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'missing', '2')), '*0\r\n');

    await c.send('ZADD', 'z', '1', 'a', '2', 'b', '3', 'c');
    assert.equal(text(await c.send('ZPOPMAX', 'z')), '*2\r\n$1\r\nc\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('ZPOPMAX', 'z', '5')), '*4\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\na\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'z', '0')), '*0\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'z', '0')), '*0\r\n');

    // ties: min pops lexicographically smallest, max pops largest
    await c.send('ZADD', 't', '1', 'a', '1', 'b', '1', 'c');
    assert.equal(text(await c.send('ZPOPMAX', 't', '2')), '*4\r\n$1\r\nc\r\n$1\r\n1\r\n$1\r\nb\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 't')), '*2\r\n$1\r\na\r\n$1\r\n1\r\n');

    await c.send('ZADD', 'z', '1', 'a');
    assert.equal(text(await c.send('ZPOPMIN', 'z', '-1')), '-ERR value is out of range, must be positive\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'z', 'abc')), '-ERR value is out of range, must be positive\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'z', '1', 'extra')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZPOPMIN')), "-ERR wrong number of arguments for 'zpopmin' command\r\n");

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZPOPMIN', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('ZPOPMAX', 'str', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('ZPOPMIN/ZPOPMAX RESP3: flat pair without count, nested pairs with count, doubles', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'z', '1', 'a', '2', 'b', '3', 'c');
    await c.send('HELLO', '3');
    assert.equal(text(await c.send('ZPOPMIN', 'z')), '*2\r\n$1\r\na\r\n,1\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'z', '1')), '*1\r\n*2\r\n$1\r\nb\r\n,2\r\n');
    await c.send('ZADD', 'z', '1', 'a', '2', 'b', '3', 'c');
    assert.equal(text(await c.send('ZPOPMAX', 'z', '2')), '*2\r\n*2\r\n$1\r\nc\r\n,3\r\n*2\r\n$1\r\nb\r\n,2\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'missing')), '*0\r\n');
    assert.equal(text(await c.send('ZPOPMIN', 'z', '0')), '*0\r\n');
  } finally { await ctx.close(); }
});

/* ------------------------------------------------------------ ZRANDMEMBER */

test('ZRANDMEMBER: nil/empty forms, positive/negative counts, WITHSCORES', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('ZRANDMEMBER', 'missing')), '$-1\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'missing', '3')), '*0\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'missing', '-3')), '*0\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'missing', '3', 'WITHSCORES')), '*0\r\n');

    await c.send('ZADD', 'r', '1', 'a');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r')), '$1\r\na\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '1')), '*1\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '5')), '*1\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '-3')), '*3\r\n$1\r\na\r\n$1\r\na\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '0')), '*0\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '-0')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '1', 'WITHSCORES')), '*2\r\n$1\r\na\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '-2', 'WITHSCORES')), '*4\r\n$1\r\na\r\n$1\r\n1\r\n$1\r\na\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', 'WITHSCORES')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '1', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '1', 'WITHSCORES', 'extra')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER')), "-ERR wrong number of arguments for 'zrandmember' command\r\n");

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZRANDMEMBER', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'str', '2')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('ZRANDMEMBER: multi-member counts are distinct for positive and exact for negative', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'r', '1', 'a', '2', 'b', '3', 'c');
    for (let i = 0; i < 20; i++) {
      const frame = await c.send('ZRANDMEMBER', 'r', '2');
      const names = frame.value.map((x) => x.value);
      assert.equal(names.length, 2);
      assert.equal(new Set(names).size, 2);
      assert.ok(names.every((n) => ['a', 'b', 'c'].includes(n)));
    }
    const all = await c.send('ZRANDMEMBER', 'r', '9');
    assert.deepEqual(all.value.map((x) => x.value).sort(), ['a', 'b', 'c']);

    const neg = await c.send('ZRANDMEMBER', 'r', '-10');
    assert.equal(neg.value.length, 10);
    assert.ok(neg.value.every((x) => ['a', 'b', 'c'].includes(x.value)));

    const ws = await c.send('ZRANDMEMBER', 'r', '3', 'WITHSCORES');
    // flat 6 elements in RESP2, every member followed by its score
    assert.equal(ws.value.length, 6);
    for (let i = 0; i < 6; i += 2) {
      const m = ws.value[i].value;
      const s = ws.value[i + 1].value;
      assert.equal(String({ a: 1, b: 2, c: 3 }[m]), s);
    }
  } finally { await ctx.close(); }
});

test('ZRANDMEMBER RESP3: nil is null, WITHSCORES nested pairs with doubles', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'r', '1', 'a');
    await c.send('HELLO', '3');
    assert.equal(text(await c.send('ZRANDMEMBER', 'missing')), '_\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r')), '$1\r\na\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '1', 'WITHSCORES')), '*1\r\n*2\r\n$1\r\na\r\n,1\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '-2', 'WITHSCORES')), '*2\r\n*2\r\n$1\r\na\r\n,1\r\n*2\r\n$1\r\na\r\n,1\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'r', '-1')), '*1\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('ZRANDMEMBER', 'missing', '2')), '*0\r\n');
  } finally { await ctx.close(); }
});

/* ---------------------------------------------------------------- ZLEXCOUNT */

test('ZLEXCOUNT bounds and errors', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'lx', '0', 'a', '0', 'b', '0', 'c', '0', 'd');
    assert.equal(text(await c.send('ZLEXCOUNT', 'lx', '-', '+')), ':4\r\n');
    assert.equal(text(await c.send('ZLEXCOUNT', 'lx', '[b', '[c')), ':2\r\n');
    assert.equal(text(await c.send('ZLEXCOUNT', 'lx', '(b', '+')), ':2\r\n');
    assert.equal(text(await c.send('ZLEXCOUNT', 'lx', '-', '(c')), ':2\r\n');
    assert.equal(text(await c.send('ZLEXCOUNT', 'lx', '+', '-')), ':0\r\n');
    assert.equal(text(await c.send('ZLEXCOUNT', 'lx', 'bad', '+')), '-ERR min or max not valid string range item\r\n');
    assert.equal(text(await c.send('ZLEXCOUNT', 'missing', '-', '+')), ':0\r\n');
    assert.equal(text(await c.send('ZLEXCOUNT', 'lx')), "-ERR wrong number of arguments for 'zlexcount' command\r\n");
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZLEXCOUNT', 'str', '-', '+')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

/* ------------------------------------------------------ ZREMRANGEBY* */

test('ZREMRANGEBYRANK removes index ranges, honours negatives, deletes empty keys', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'r', '1', 'a', '2', 'b', '3', 'c', '4', 'd', '5', 'e');
    assert.equal(text(await c.send('ZREMRANGEBYRANK', 'r', '0', '1')), ':2\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '0', '-1')), '*3\r\n$1\r\nc\r\n$1\r\nd\r\n$1\r\ne\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYRANK', 'r', '-1', '-1')), ':1\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYRANK', 'r', '5', '9')), ':0\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYRANK', 'r', 'a', 'b')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYRANK', 'r', '0')), "-ERR wrong number of arguments for 'zremrangebyrank' command\r\n");
    assert.equal(text(await c.send('ZREMRANGEBYRANK', 'r', '-100', '100')), ':2\r\n');
    assert.equal(text(await c.send('EXISTS', 'r')), ':0\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYRANK', 'missing', '0', '1')), ':0\r\n');
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZREMRANGEBYRANK', 'str', '0', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('ZREMRANGEBYSCORE removes score ranges, honours exclusive bounds and deletes empty keys', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'r', '1', 'a', '2', 'b', '3', 'c', '4', 'd', '5', 'e');
    assert.equal(text(await c.send('ZREMRANGEBYSCORE', 'r', '3', '4')), ':2\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '0', '-1')), '*3\r\n$1\r\na\r\n$1\r\nb\r\n$1\r\ne\r\n');
    await c.send('ZADD', 'r', '3', 'c');
    assert.equal(text(await c.send('ZREMRANGEBYSCORE', 'r', '(1', '2')), ':1\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '0', '-1')), '*3\r\n$1\r\na\r\n$1\r\nc\r\n$1\r\ne\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYSCORE', 'r', 'bad', '2')), '-ERR min or max is not a float\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYSCORE', 'r', '-inf', '+inf')), ':3\r\n');
    assert.equal(text(await c.send('EXISTS', 'r')), ':0\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYSCORE', 'missing', '0', '1')), ':0\r\n');
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZREMRANGEBYSCORE', 'str', '0', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

/* ------------------------------------------------- ZUNIONSTORE/ZINTERSTORE */

test('ZUNIONSTORE/ZINTERSTORE: union/intersection, weights, aggregates, sets, errors', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'z1', '1', 'a', '2', 'b');
    await c.send('ZADD', 'z2', '3', 'b', '4', 'c');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '2', 'z1', 'z2')), ':3\r\n');
    assert.equal(text(await c.send('ZRANGE', 'out', '0', '-1', 'WITHSCORES')), '*6\r\n$1\r\na\r\n$1\r\n1\r\n$1\r\nc\r\n$1\r\n4\r\n$1\r\nb\r\n$1\r\n5\r\n');
    assert.equal(text(await c.send('ZINTERSTORE', 'out', '2', 'z1', 'z2')), ':1\r\n');
    assert.equal(text(await c.send('ZRANGE', 'out', '0', '-1', 'WITHSCORES')), '*2\r\n$1\r\nb\r\n$1\r\n5\r\n');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '2', 'z1', 'z2', 'WEIGHTS', '2', '3', 'AGGREGATE', 'SUM')), ':3\r\n');
    assert.equal(text(await c.send('ZRANGE', 'out', '0', '-1', 'WITHSCORES')), '*6\r\n$1\r\na\r\n$1\r\n2\r\n$1\r\nc\r\n$2\r\n12\r\n$1\r\nb\r\n$2\r\n13\r\n');
    assert.equal(text(await c.send('ZINTERSTORE', 'out', '2', 'z1', 'z2', 'AGGREGATE', 'MAX')), ':1\r\n');
    assert.equal(text(await c.send('ZRANGE', 'out', '0', '-1', 'WITHSCORES')), '*2\r\n$1\r\nb\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '2', 'z1', 'z2', 'AGGREGATE', 'MIN')), ':3\r\n');

    // destination may be a source: read before writing
    assert.equal(text(await c.send('ZUNIONSTORE', 'z1', '2', 'z1', 'z2')), ':3\r\n');
    assert.equal(text(await c.send('ZRANGE', 'z1', '0', '-1', 'WITHSCORES')), '*6\r\n$1\r\na\r\n$1\r\n1\r\n$1\r\nc\r\n$1\r\n4\r\n$1\r\nb\r\n$1\r\n5\r\n');
    await c.send('DEL', 'z1');
    await c.send('ZADD', 'z1', '1', 'a', '2', 'b');

    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '0', 'x')), "-ERR at least 1 input key is needed for 'zunionstore' command\r\n");
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', 'abc', 'z1')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '3', 'z1', 'z2')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '1', 'z1', 'BOGUS', 'x')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '2', 'z1', 'z2', 'WEIGHTS', '1', 'abc')), '-ERR weight value is not a float\r\n');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '2', 'z1', 'z2', 'AGGREGATE', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '2', 'z1', 'z2', 'WEIGHTS', '1')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZINTERSTORE')), "-ERR wrong number of arguments for 'zinterstore' command\r\n");

    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '1', 'missingz')), ':0\r\n');
    assert.equal(text(await c.send('EXISTS', 'out')), ':0\r\n');

    await c.send('SADD', 's1', '5', '6');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '2', 'z1', 's1')), ':4\r\n');
    assert.equal(text(await c.send('ZRANGE', 'out', '0', '-1', 'WITHSCORES')), '*8\r\n$1\r\n5\r\n$1\r\n1\r\n$1\r\n6\r\n$1\r\n1\r\n$1\r\na\r\n$1\r\n1\r\n$1\r\nb\r\n$1\r\n2\r\n');

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZUNIONSTORE', 'out', '1', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

/* ---------------------------------------------------------------- SWAPDB */

test('SWAPDB swaps keyspaces, validates indexes, and signals existing watched keys only', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SELECT', '1');
    await c.send('HSET', 'h', 'f', '1');
    await c.send('SELECT', '0');
    await c.send('RPUSH', 'l', 'x');
    assert.equal(text(await c.send('SWAPDB', '0', '1')), '+OK\r\n');
    assert.equal(text(await c.send('TYPE', 'h')), '+hash\r\n');
    assert.equal(text(await c.send('TYPE', 'l')), '+none\r\n');
    await c.send('SELECT', '1');
    assert.equal(text(await c.send('LRANGE', 'l', '0', '-1')), '*1\r\n$1\r\nx\r\n');
    await c.send('SELECT', '0');
    assert.equal(text(await c.send('SWAPDB', '0', '0')), '+OK\r\n');
    assert.equal(text(await c.send('SWAPDB', '0', '16')), '-ERR DB index is out of range\r\n');
    assert.equal(text(await c.send('SWAPDB', '16', '0')), '-ERR DB index is out of range\r\n');
    assert.equal(text(await c.send('SWAPDB', '-1', '0')), '-ERR DB index is out of range\r\n');
    assert.equal(text(await c.send('SWAPDB', 'abc', '0')), '-ERR invalid first DB index\r\n');
    assert.equal(text(await c.send('SWAPDB', '0', 'abc')), '-ERR invalid second DB index\r\n');
    assert.equal(text(await c.send('SWAPDB', '0')), "-ERR wrong number of arguments for 'swapdb' command\r\n");
    assert.equal(text(await c.send('SWAPDB', '0', '1', 'extra')), "-ERR wrong number of arguments for 'swapdb' command\r\n");
    assert.equal(text(await c.send('SWAPDB', '0', '15')), '+OK\r\n');

    // existing watched key aborts after SWAPDB
    await other.send('FLUSHALL');
    await c.send('SET', 'k', 'v');
    await c.send('WATCH', 'k');
    await other.send('SWAPDB', '0', '1');
    await c.send('MULTI');
    await c.send('SET', 'a', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    // a watched key that exists in neither DB is not signalled
    await other.send('FLUSHALL');
    await c.send('WATCH', 'ghost');
    await other.send('SWAPDB', '0', '1');
    await c.send('MULTI');
    await c.send('SET', 'a', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');
  } finally { await ctx.close(); }
});
