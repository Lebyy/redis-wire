import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';

/* ------------------------------------------------ ZRANGEBYSCORE family */

test('ZRANGEBYSCORE/ZREVRANGEBYSCORE mirror ZRANGE BYSCORE forms and errors', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'r', '1', 'a', '2', 'b', '3', 'c', '4', 'd', '5', 'e');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '2', '4')), '*3\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\nd\r\n');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '(2', '4')), '*2\r\n$1\r\nc\r\n$1\r\nd\r\n');
    assert.equal(
      text(await c.send('ZRANGEBYSCORE', 'r', '2', '4', 'WITHSCORES')),
      '*6\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\nc\r\n$1\r\n3\r\n$1\r\nd\r\n$1\r\n4\r\n',
    );
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '-inf', '+inf', 'LIMIT', '1', '2')), '*2\r\n$1\r\nb\r\n$1\r\nc\r\n');
    assert.equal(
      text(await c.send('ZRANGEBYSCORE', 'r', '-inf', '+inf', 'WITHSCORES', 'LIMIT', '1', '2')),
      '*4\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\nc\r\n$1\r\n3\r\n',
    );
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '-inf', '+inf', 'LIMIT', '0', '-1')), '*5\r\n$1\r\na\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\nd\r\n$1\r\ne\r\n');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '4', '2')), '*0\r\n');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'missing', '0', '1')), '*0\r\n');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '-inf', '+inf', 'LIMIT', '1')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '-inf', '+inf', 'LIMIT', 'abc', '2')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '-inf', '+inf', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', 'bad', '4')), '-ERR min or max is not a float\r\n');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '2')), "-ERR wrong number of arguments for 'zrangebyscore' command\r\n");

    assert.equal(text(await c.send('ZREVRANGEBYSCORE', 'r', '4', '2')), '*3\r\n$1\r\nd\r\n$1\r\nc\r\n$1\r\nb\r\n');
    assert.equal(text(await c.send('ZREVRANGEBYSCORE', 'r', '4', '2', 'WITHSCORES')), '*6\r\n$1\r\nd\r\n$1\r\n4\r\n$1\r\nc\r\n$1\r\n3\r\n$1\r\nb\r\n$1\r\n2\r\n');
    assert.equal(text(await c.send('ZREVRANGEBYSCORE', 'r', '+inf', '-inf', 'LIMIT', '1', '2')), '*2\r\n$1\r\nd\r\n$1\r\nc\r\n');
    assert.equal(text(await c.send('ZREVRANGEBYSCORE', 'r', '2', '4')), '*0\r\n');
    assert.equal(text(await c.send('ZREVRANGEBYSCORE', 'r', 'bad', '2')), '-ERR min or max is not a float\r\n');

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'str', '0', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');

    await c.send('HELLO', '3');
    assert.equal(text(await c.send('ZRANGEBYSCORE', 'r', '1', '2', 'WITHSCORES')), '*2\r\n*2\r\n$1\r\na\r\n,1\r\n*2\r\n$1\r\nb\r\n,2\r\n');
    assert.equal(text(await c.send('ZREVRANGEBYSCORE', 'r', '2', '1', 'WITHSCORES')), '*2\r\n*2\r\n$1\r\nb\r\n,2\r\n*2\r\n$1\r\na\r\n,1\r\n');
  } finally { await ctx.close(); }
});

test('ZRANGEBYLEX/ZREVRANGEBYLEX/ZREMRANGEBYLEX bounds, limits, WITHSCORES error', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'lx', '0', 'a', '0', 'b', '0', 'c', '0', 'd', '0', 'e');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'lx', '[b', '[d')), '*3\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\nd\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'lx', '-', '+')), '*5\r\n$1\r\na\r\n$1\r\nb\r\n$1\r\nc\r\n$1\r\nd\r\n$1\r\ne\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'lx', '(b', '+', 'LIMIT', '1', '2')), '*2\r\n$1\r\nd\r\n$1\r\ne\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'lx', '-', '+', 'LIMIT', '10', '2')), '*0\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'lx', '-', '+', 'WITHSCORES')), '-ERR syntax error, WITHSCORES not supported in combination with BYLEX\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'lx', 'bad', '+')), '-ERR min or max not valid string range item\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'lx', '-', '+', 'LIMIT', '1')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'lx', '-', '+', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'missing', '-', '+')), '*0\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'lx', '-')), "-ERR wrong number of arguments for 'zrangebylex' command\r\n");

    assert.equal(text(await c.send('ZREVRANGEBYLEX', 'lx', '[d', '[a')), '*4\r\n$1\r\nd\r\n$1\r\nc\r\n$1\r\nb\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('ZREVRANGEBYLEX', 'lx', '+', '-', 'LIMIT', '1', '2')), '*2\r\n$1\r\nd\r\n$1\r\nc\r\n');
    assert.equal(text(await c.send('ZREVRANGEBYLEX', 'lx', 'bad', '+')), '-ERR min or max not valid string range item\r\n');

    await c.send('ZREMRANGEBYLEX', 'lx', '[b', '[d');
    assert.equal(text(await c.send('ZRANGE', 'lx', '0', '-1')), '*2\r\n$1\r\na\r\n$1\r\ne\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYLEX', 'lx', '-', '(c')), ':1\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYLEX', 'lx', '-', '+')), ':1\r\n');
    assert.equal(text(await c.send('EXISTS', 'lx')), ':0\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYLEX', 'missing', '-', '+')), ':0\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYLEX', 'lx', 'bad', '+')), '-ERR min or max not valid string range item\r\n');
    assert.equal(text(await c.send('ZREMRANGEBYLEX', 'lx', '-')), "-ERR wrong number of arguments for 'zremrangebylex' command\r\n");
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZREMRANGEBYLEX', 'str', '-', '+')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('ZRANGEBYLEX', 'str', '-', '+')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

/* ---------------------------------------------------------- ZRANGESTORE */

test('ZRANGESTORE stores ranges (all forms), deletes empty destinations, validates options', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'r', '1', 'a', '2', 'b', '3', 'c', '4', 'd', '5', 'e');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', '0', '2')), ':3\r\n');
    assert.equal(text(await c.send('ZRANGE', 'dst', '0', '-1', 'WITHSCORES')), '*6\r\n$1\r\na\r\n$1\r\n1\r\n$1\r\nb\r\n$1\r\n2\r\n$1\r\nc\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', '2', '4', 'BYSCORE')), ':3\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', '5', '2', 'BYSCORE', 'REV', 'LIMIT', '0', '2')), ':2\r\n');
    assert.equal(text(await c.send('ZRANGE', 'dst', '0', '-1', 'WITHSCORES')), '*4\r\n$1\r\nd\r\n$1\r\n4\r\n$1\r\ne\r\n$1\r\n5\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', '5', '10')), ':0\r\n');
    assert.equal(text(await c.send('EXISTS', 'dst')), ':0\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'missing', '0', '-1')), ':0\r\n');

    await c.send('ZADD', 'lx', '0', 'a', '0', 'b');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'lx', '[a', '[b', 'BYLEX')), ':2\r\n');
    assert.equal(text(await c.send('ZRANGE', 'dst', '0', '-1')), '*2\r\n$1\r\na\r\n$1\r\nb\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'lx', '[b', '[a', 'BYLEX', 'REV')), ':2\r\n');

    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', '0', '2', 'WITHSCORES')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', '0', '2', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', '0', '2', 'LIMIT', '1', '2')), '-ERR syntax error, LIMIT is only supported in combination with either BYSCORE or BYLEX\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', '0', '2', 'BYSCORE', 'BYLEX')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', 'bad', '2', 'BYSCORE')), '-ERR min or max is not a float\r\n');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'r', '0')), "-ERR wrong number of arguments for 'zrangestore' command\r\n");
    assert.equal(text(await c.send('ZRANGESTORE')), "-ERR wrong number of arguments for 'zrangestore' command\r\n");

    // source == destination: reads before writing
    assert.equal(text(await c.send('ZRANGESTORE', 'r', 'r', '0', '1')), ':2\r\n');
    assert.equal(text(await c.send('ZRANGE', 'r', '0', '-1')), '*2\r\n$1\r\na\r\n$1\r\nb\r\n');

    // non-zset source is quiet if missing, WRONGTYPE if it exists; wrong-typed dest is overwritten
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst', 'str', '0', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    await c.send('SET', 'dst2', 'x');
    assert.equal(text(await c.send('ZRANGESTORE', 'dst2', 'lx', '0', '0')), ':1\r\n');
    assert.equal(text(await c.send('TYPE', 'dst2')), '+zset\r\n');
  } finally { await ctx.close(); }
});

/* -------------------------------------------------- ZDIFF / ZINTERCARD */

test('ZDIFF/ZDIFFSTORE differences, sets as inputs, WITHSCORES and errors', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'z1', '1', 'a', '2', 'b');
    await c.send('ZADD', 'z2', '3', 'b', '4', 'c');
    await c.send('ZADD', 'z3', '1', 'a', '9', 'd');
    assert.equal(text(await c.send('ZDIFF', '2', 'z1', 'z2')), '*1\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('ZDIFF', '2', 'z1', 'z2', 'WITHSCORES')), '*2\r\n$1\r\na\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('ZDIFF', '3', 'z1', 'z2', 'z3')), '*0\r\n');
    assert.equal(text(await c.send('ZDIFF', '1', 'z1')), '*2\r\n$1\r\na\r\n$1\r\nb\r\n');
    assert.equal(text(await c.send('ZDIFF', '1', 'missing')), '*0\r\n');
    assert.equal(text(await c.send('ZDIFF', '2', 'missing', 'z1')), '*0\r\n');
    assert.equal(text(await c.send('ZDIFF', '2', 'z1', 'z2', 'EXTRA')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZDIFF', '0')), "-ERR wrong number of arguments for 'zdiff' command\r\n");
    assert.equal(text(await c.send('ZDIFF', '0', 'x')), "-ERR at least 1 input key is needed for 'zdiff' command\r\n");
    assert.equal(text(await c.send('ZDIFF', 'abc', 'z1')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZDIFF', '3', 'z1', 'z2')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZDIFF')), "-ERR wrong number of arguments for 'zdiff' command\r\n");

    // sets participate with score 1; scores in the result come from the first key
    await c.send('SADD', 's1', '5', '6');
    assert.equal(text(await c.send('ZDIFF', '2', 'z1', 's1')), '*2\r\n$1\r\na\r\n$1\r\nb\r\n');
    assert.equal(text(await c.send('ZDIFF', '2', 'z1', 's1', 'WITHSCORES')), '*4\r\n$1\r\na\r\n$1\r\n1\r\n$1\r\nb\r\n$1\r\n2\r\n');
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZDIFF', '1', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');

    assert.equal(text(await c.send('ZDIFFSTORE', 'out', '2', 'z1', 'z2')), ':1\r\n');
    assert.equal(text(await c.send('ZRANGE', 'out', '0', '-1', 'WITHSCORES')), '*2\r\n$1\r\na\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('ZDIFFSTORE', 'out', '2', 'z1', 'z3')), ':1\r\n');
    assert.equal(text(await c.send('EXISTS', 'out')), ':1\r\n');
    // destination as source
    assert.equal(text(await c.send('ZDIFFSTORE', 'z1', '2', 'z1', 'z2')), ':1\r\n');
    assert.equal(text(await c.send('ZRANGE', 'z1', '0', '-1', 'WITHSCORES')), '*2\r\n$1\r\na\r\n$1\r\n1\r\n');
    assert.equal(text(await c.send('ZDIFFSTORE', 'out', '0')), "-ERR wrong number of arguments for 'zdiffstore' command\r\n");
    assert.equal(text(await c.send('ZDIFFSTORE', 'out', 'abc', 'z1')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZDIFFSTORE', 'out', '2', 'z1', 'z2', 'WITHSCORES')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZDIFFSTORE')), "-ERR wrong number of arguments for 'zdiffstore' command\r\n");
    assert.equal(text(await c.send('ZDIFFSTORE', 'out', '1', 'missingkey')), ':0\r\n');
    assert.equal(text(await c.send('EXISTS', 'out')), ':0\r\n');
    assert.equal(text(await c.send('ZDIFFSTORE', 'out', '1', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('ZINTERCARD counts intersections with LIMIT and validates arguments', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('ZADD', 'z1', '1', 'a', '2', 'b');
    await c.send('ZADD', 'z2', '3', 'b', '4', 'c');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'z2')), ':1\r\n');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'z2', 'LIMIT', '1')), ':1\r\n');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'z2', 'LIMIT', '0')), ':1\r\n');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'z2', 'LIMIT', '5')), ':1\r\n');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'z2', 'LIMIT', '-1')), "-ERR LIMIT can't be negative\r\n");
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'z2', 'LIMIT')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'z2', 'LIMIT', 'abc')), "-ERR LIMIT can't be negative\r\n");
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'z2', 'EXTRA')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'missing')), ':0\r\n');
    assert.equal(text(await c.send('ZINTERCARD', '0')), "-ERR wrong number of arguments for 'zintercard' command\r\n");
    assert.equal(text(await c.send('ZINTERCARD', '0', 'x')), "-ERR at least 1 input key is needed for 'zintercard' command\r\n");
    assert.equal(text(await c.send('ZINTERCARD', 'abc', 'z1')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('ZINTERCARD', '3', 'z1', 'z2')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('ZINTERCARD')), "-ERR wrong number of arguments for 'zintercard' command\r\n");

    await c.send('SADD', 's1', '5', '6');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 's1')), ':0\r\n');
    await c.send('SADD', 's2', 'a', 'x');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 's2')), ':1\r\n');
    // LIMIT stops counting early (one shared member, limit 1)
    await c.send('ZADD', 'm1', '1', 'a', '2', 'b', '3', 'c');
    await c.send('ZADD', 'm2', '1', 'a', '2', 'b', '3', 'c');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'm1', 'm2', 'LIMIT', '2')), ':2\r\n');
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('ZINTERCARD', '1', 'str')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');

    await c.send('HELLO', '3');
    // z1 was reduced to {a} by the ZDIFFSTORE destination-as-source case above
    assert.equal(text(await c.send('ZDIFF', '2', 'z1', 'z2', 'WITHSCORES')), '*1\r\n*2\r\n$1\r\na\r\n,1\r\n');
    assert.equal(text(await c.send('ZINTERCARD', '2', 'z1', 'z2')), ':1\r\n');
  } finally { await ctx.close(); }
});

test('ZREMRANGEBYLEX, ZRANGESTORE and ZDIFFSTORE touch watchers', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await other.send('ZADD', 'lx', '0', 'a', '0', 'b');
    await c.send('WATCH', 'lx');
    await other.send('ZREMRANGEBYLEX', 'lx', '[a', '[a');
    await c.send('MULTI');
    await c.send('SET', 'ok', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    // a lex range that removes nothing does not touch the key
    await c.send('WATCH', 'lx');
    await other.send('ZREMRANGEBYLEX', 'lx', '[zz', '[zz');
    await c.send('MULTI');
    await c.send('SET', 'ok', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');

    await other.send('ZADD', 'src', '1', 'a');
    await c.send('WATCH', 'dst');
    await other.send('ZRANGESTORE', 'dst', 'src', '0', '-1');
    await c.send('MULTI');
    await c.send('SET', 'ok2', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    await other.send('ZADD', 'd1', '1', 'a', '2', 'b');
    await other.send('ZADD', 'd2', '1', 'b');
    await c.send('WATCH', 'dout');
    await other.send('ZDIFFSTORE', 'dout', '2', 'd1', 'd2');
    await c.send('MULTI');
    await c.send('SET', 'ok3', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');
  } finally { await ctx.close(); }
});
