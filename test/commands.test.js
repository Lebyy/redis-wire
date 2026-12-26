import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';
import { encodeCommand } from '../src/resp.js';

test('strings: SET/GET/APPEND/STRLEN/TYPE', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('PING')), '+PONG\r\n');
    assert.equal(text(await c.send('PING', 'hi')), '$2\r\nhi\r\n');
    assert.equal(text(await c.send('GET', 'missing')), '$-1\r\n');
    assert.equal(text(await c.send('SET', 'k', 'v')), '+OK\r\n');
    assert.equal(text(await c.send('GET', 'k')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('TYPE', 'k')), '+string\r\n');
    assert.equal(text(await c.send('TYPE', 'missing')), '+none\r\n');
    assert.equal(text(await c.send('APPEND', 'k', 'xy')), ':3\r\n');
    assert.equal(text(await c.send('GET', 'k')), '$3\r\nvxy\r\n');
    assert.equal(text(await c.send('STRLEN', 'k')), ':3\r\n');
    assert.equal(text(await c.send('STRLEN', 'missing')), ':0\r\n');
  } finally { await ctx.close(); }
});

test('strings: INCR/DECR are 64-bit and overflow like redis', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SET', 'n', '10');
    assert.equal(text(await c.send('INCR', 'n')), ':11\r\n');
    assert.equal(text(await c.send('DECR', 'n')), ':10\r\n');
    assert.equal(text(await c.send('INCRBY', 'n', '5')), ':15\r\n');
    assert.equal(text(await c.send('DECRBY', 'n', '3')), ':12\r\n');

    await c.send('SET', 's', 'abc');
    assert.equal(text(await c.send('INCR', 's')), '-ERR value is not an integer or out of range\r\n');

    await c.send('SET', 'max', '9223372036854775807');
    assert.equal(text(await c.send('INCR', 'max')), '-ERR increment or decrement would overflow\r\n');
    assert.equal(text(await c.send('DECR', 'max')), ':9223372036854775806\r\n');
    assert.equal(text(await c.send('GET', 'max')), '$19\r\n9223372036854775806\r\n');

    await c.send('SET', 'zero', '0');
    assert.equal(text(await c.send('DECR', 'zero')), ':-1\r\n');
    assert.equal(text(await c.send('INCR', 'missing')), ':1\r\n');
  } finally { await ctx.close(); }
});

test('strings: SET options NX/XX/EX/PX/KEEPTTL', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('SET', 'k', 'v1', 'NX')), '+OK\r\n');
    assert.equal(text(await c.send('SET', 'k', 'v2', 'NX')), '$-1\r\n');
    assert.equal(text(await c.send('GET', 'k')), '$2\r\nv1\r\n');
    assert.equal(text(await c.send('SET', 'k', 'v3', 'XX')), '+OK\r\n');
    assert.equal(text(await c.send('SET', 'nope', 'v', 'XX')), '$-1\r\n');
    assert.equal(text(await c.send('GET', 'nope')), '$-1\r\n');

    await c.send('SET', 't', 'v', 'EX', '100');
    assert.equal(text(await c.send('TTL', 't')), ':100\r\n');
    await c.send('SET', 't', 'v2', 'KEEPTTL');
    assert.equal(text(await c.send('GET', 't')), '$2\r\nv2\r\n');
    assert.equal(text(await c.send('TTL', 't')), ':100\r\n');
    await c.send('SET', 't', 'v3');
    assert.equal(text(await c.send('TTL', 't')), ':-1\r\n');

    assert.equal(text(await c.send('SET', 'k', 'v', 'EX', '0')), "-ERR invalid expire time in 'set' command\r\n");
    assert.equal(text(await c.send('SET', 'k', 'v', 'EX', '10', 'PX', '10')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('SET', 'k', 'v', 'NX', 'XX')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('SET', 'k', 'v', 'BOGUS', '1')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('SET', 'k', 'v', 'EX', 'abc')), '-ERR value is not an integer or out of range\r\n');
  } finally { await ctx.close(); }
});

test('strings: MSET/MGET/SETNX/DEL/EXISTS', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('MSET', 'a', '1', 'b', '2')), '+OK\r\n');
    assert.equal(text(await c.send('MGET', 'a', 'b', 'nope')), '*3\r\n$1\r\n1\r\n$1\r\n2\r\n$-1\r\n');
    assert.equal(text(await c.send('SETNX', 'a', 'x')), ':0\r\n');
    assert.equal(text(await c.send('SETNX', 'c', 'y')), ':1\r\n');
    assert.equal(text(await c.send('EXISTS', 'a', 'b', 'nope')), ':2\r\n');
    assert.equal(text(await c.send('EXISTS', 'a', 'a')), ':2\r\n');
    assert.equal(text(await c.send('DEL', 'a', 'b', 'nope')), ':2\r\n');
    assert.equal(text(await c.send('EXISTS', 'a')), ':0\r\n');
    assert.equal(text(await c.send('MSET', 'a', '1', 'b')), "-ERR wrong number of arguments for 'mset' command\r\n");

    await c.send('HSET', 'h', 'f', '1');
    assert.equal(text(await c.send('MGET', 'h', 'c')), '*2\r\n$-1\r\n$1\r\ny\r\n');
  } finally { await ctx.close(); }
});

test('expiry: lazy expiry driven by the injected clock', async () => {
  let now = 1_000_000;
  const ctx = await start({ now: () => now });
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('TTL', 'missing')), ':-2\r\n');
    assert.equal(text(await c.send('PTTL', 'missing')), ':-2\r\n');
    await c.send('SET', 'k', 'v');
    assert.equal(text(await c.send('TTL', 'k')), ':-1\r\n');
    assert.equal(text(await c.send('PTTL', 'k')), ':-1\r\n');

    await c.send('SET', 'k', 'v', 'EX', '10');
    assert.equal(text(await c.send('PTTL', 'k')), ':10000\r\n');
    assert.equal(text(await c.send('TTL', 'k')), ':10\r\n');

    now += 5000;
    assert.equal(text(await c.send('GET', 'k')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('TTL', 'k')), ':5\r\n');

    now += 4999;
    assert.equal(text(await c.send('PTTL', 'k')), ':1\r\n');
    assert.equal(text(await c.send('TTL', 'k')), ':0\r\n');

    now += 1;
    assert.equal(text(await c.send('GET', 'k')), '$-1\r\n');
    assert.equal(text(await c.send('EXISTS', 'k')), ':0\r\n');
    assert.equal(text(await c.send('TTL', 'k')), ':-2\r\n');

    await c.send('SET', 'e', 'v');
    assert.equal(text(await c.send('EXPIRE', 'e', '0')), ':1\r\n');
    assert.equal(text(await c.send('EXISTS', 'e')), ':0\r\n');
    await c.send('SET', 'e', 'v');
    assert.equal(text(await c.send('EXPIRE', 'e', '-1')), ':1\r\n');
    assert.equal(text(await c.send('EXISTS', 'e')), ':0\r\n');
    assert.equal(text(await c.send('EXPIRE', 'missing', '10')), ':0\r\n');
    assert.equal(text(await c.send('EXPIRE', 'e', 'abc')), '-ERR value is not an integer or out of range\r\n');
  } finally { await ctx.close(); }
});

test('hashes: HSET/HGET/HGETALL/HDEL/HKEYS/HINCRBY', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('HSET', 'h', 'f', '1', 'g', '2')), ':2\r\n');
    assert.equal(text(await c.send('HSET', 'h', 'f', '9')), ':0\r\n');
    assert.equal(text(await c.send('HGET', 'h', 'f')), '$1\r\n9\r\n');
    assert.equal(text(await c.send('HGET', 'h', 'nope')), '$-1\r\n');
    assert.equal(text(await c.send('HGET', 'missing', 'f')), '$-1\r\n');
    assert.equal(text(await c.send('HGETALL', 'h')), '*4\r\n$1\r\nf\r\n$1\r\n9\r\n$1\r\ng\r\n$1\r\n2\r\n');
    assert.equal(text(await c.send('HKEYS', 'h')), '*2\r\n$1\r\nf\r\n$1\r\ng\r\n');
    assert.equal(text(await c.send('HDEL', 'h', 'g')), ':1\r\n');
    assert.equal(text(await c.send('HDEL', 'h', 'g')), ':0\r\n');
    assert.equal(text(await c.send('HINCRBY', 'h', 'f', '3')), ':12\r\n');
    await c.send('HSET', 'h', 'bad', 'x');
    assert.equal(text(await c.send('HINCRBY', 'h', 'bad', '1')), '-ERR hash value is not an integer\r\n');
    assert.equal(text(await c.send('HGETALL', 'missing')), '*0\r\n');
    assert.equal(text(await c.send('HKEYS', 'missing')), '*0\r\n');
    assert.equal(text(await c.send('HSET', 'h', 'f')), "-ERR wrong number of arguments for 'hset' command\r\n");
    assert.equal(text(await c.send('HSET', 'h', 'f', '1', 'g')), "-ERR wrong number of arguments for 'hset' command\r\n");
    assert.equal(text(await c.send('HSET', 'h')), "-ERR wrong number of arguments for 'hset' command\r\n");

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('HGET', 'str', 'f')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('lists: RPUSH/LPUSH/LRANGE/LPOP/RPOP/LLEN', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('RPUSH', 'l', 'a', 'b', 'c')), ':3\r\n');
    assert.equal(text(await c.send('LRANGE', 'l', '0', '-1')), '*3\r\n$1\r\na\r\n$1\r\nb\r\n$1\r\nc\r\n');
    assert.equal(text(await c.send('LLEN', 'l')), ':3\r\n');
    assert.equal(text(await c.send('LPOP', 'l')), '$1\r\na\r\n');
    assert.equal(text(await c.send('RPOP', 'l')), '$1\r\nc\r\n');
    assert.equal(text(await c.send('LRANGE', 'l', '0', '-1')), '*1\r\n$1\r\nb\r\n');
    assert.equal(text(await c.send('LPOP', 'l')), '$1\r\nb\r\n');
    assert.equal(text(await c.send('LPOP', 'l')), '$-1\r\n');
    assert.equal(text(await c.send('LLEN', 'l')), ':0\r\n');

    assert.equal(text(await c.send('LPUSH', 'l2', 'a', 'b')), ':2\r\n');
    assert.equal(text(await c.send('LRANGE', 'l2', '0', '-1')), '*2\r\n$1\r\nb\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('LRANGE', 'l2', '-1', '-1')), '*1\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('LRANGE', 'l2', '5', '10')), '*0\r\n');
    assert.equal(text(await c.send('LRANGE', 'l2', '-100', '100')), '*2\r\n$1\r\nb\r\n$1\r\na\r\n');
    assert.equal(text(await c.send('LRANGE', 'l2', 'a', 'b')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('LLEN', 'missing')), ':0\r\n');
    assert.equal(text(await c.send('LPOP', 'missing')), '$-1\r\n');

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('LPUSH', 'str', 'x')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('sets: SADD/SREM/SMEMBERS/SISMEMBER/SCARD', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('SADD', 's', '3', '1', '2')), ':3\r\n');
    assert.equal(text(await c.send('SMEMBERS', 's')), '*3\r\n$1\r\n1\r\n$1\r\n2\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('SISMEMBER', 's', '2')), ':1\r\n');
    assert.equal(text(await c.send('SISMEMBER', 's', '9')), ':0\r\n');
    assert.equal(text(await c.send('SCARD', 's')), ':3\r\n');
    assert.equal(text(await c.send('SREM', 's', '1')), ':1\r\n');
    assert.equal(text(await c.send('SREM', 's', '99')), ':0\r\n');
    assert.equal(text(await c.send('SMEMBERS', 's')), '*2\r\n$1\r\n2\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('SADD', 's', '1', '1')), ':1\r\n');
    assert.equal(text(await c.send('SMEMBERS', 'missing')), '*0\r\n');
    assert.equal(text(await c.send('SISMEMBER', 'missing', '1')), ':0\r\n');

    await c.send('SADD', 'names', 'bob', 'ann');
    assert.equal(text(await c.send('SMEMBERS', 'names')), '*2\r\n$3\r\nbob\r\n$3\r\nann\r\n');

    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('SADD', 'str', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('RESP3: HELLO switches encodings; maps, sets, nulls, booleans', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    const hello = text(await c.send('HELLO', '3'));
    assert.match(hello, /^%7\r\n\$6\r\nserver\r\n\$5\r\nredis\r\n/);
    assert.match(hello, /\$5\r\nproto\r\n:3\r\n/);
    assert.equal(text(await c.send('PING')), '+PONG\r\n');
    assert.equal(text(await c.send('GET', 'nope')), '_\r\n');
    await c.send('HSET', 'h', 'f', '1', 'g', '2');
    assert.equal(text(await c.send('HGETALL', 'h')), '%2\r\n$1\r\nf\r\n$1\r\n1\r\n$1\r\ng\r\n$1\r\n2\r\n');
    await c.send('SADD', 's', '3', '1', '2');
    assert.equal(text(await c.send('SMEMBERS', 's')), '~3\r\n$1\r\n1\r\n$1\r\n2\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('SISMEMBER', 's', '2')), ':1\r\n');
    assert.equal(text(await c.send('LPOP', 'missing')), '_\r\n');
    assert.equal(text(await c.send('HGETALL', 'missing')), '%0\r\n');
    assert.equal(text(await c.send('SMEMBERS', 'missing')), '~0\r\n');
    assert.equal(text(await c.send('HELLO', '3')), text(await c.send('HELLO', '3')));

    const back = text(await c.send('HELLO', '2'));
    assert.match(back, /^\*14\r\n/);
    assert.equal(text(await c.send('GET', 'nope')), '$-1\r\n');

    assert.equal(text(await c.send('HELLO', '9')), '-NOPROTO unsupported protocol version\r\n');
  } finally { await ctx.close(); }
});

test('errors: arity, unknown command, wrong type', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('GET')), "-ERR wrong number of arguments for 'get' command\r\n");
    assert.equal(text(await c.send('GET', 'a', 'b')), "-ERR wrong number of arguments for 'get' command\r\n");
    assert.equal(text(await c.send('FOO')), "-ERR unknown command 'FOO'\r\n");
    assert.equal(text(await c.send('FOO', 'a', 'b')), "-ERR unknown command 'FOO', with args beginning with: 'a' 'b' \r\n");
    await c.send('SET', 'k', 'v');
    assert.equal(text(await c.send('LPOP', 'k')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('GET', 'k')), '$1\r\nv\r\n');
  } finally { await ctx.close(); }
});

test('inline protocol: pipelined inline lines and quoted arguments', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    c.socket.write('PING\r\nSET inline "hello world"\r\nGET inline\r\n');
    assert.equal(text(await c.next()), '+PONG\r\n');
    assert.equal(text(await c.next()), '+OK\r\n');
    assert.equal(text(await c.next()), '$11\r\nhello world\r\n');

    c.socket.write('SET a 1\r\nINCR a\r\n');
    assert.equal(text(await c.next()), '+OK\r\n');
    assert.equal(text(await c.next()), ':2\r\n');
  } finally { await ctx.close(); }
});

test('pipelining: replies stay in command order', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    c.socket.write(Buffer.concat([
      encodeCommand(['SET', 'p', 'x']),
      ...Array.from({ length: 20 }, () => encodeCommand(['INCR', 'p'])),
    ]));
    assert.equal(text(await c.next()), '+OK\r\n');
    for (let i = 0; i < 20; i++) {
      const frame = await c.next();
      assert.equal(frame.type, 'error', 'INCR on a non-integer errors, in order');
      assert.match(frame.value, /^ERR value is not an integer/);
    }

    await c.send('SET', 'q', '41');
    c.socket.write(Buffer.concat(Array.from({ length: 5 }, () => encodeCommand(['INCR', 'q']))));
    const values = [];
    for (let i = 0; i < 5; i++) values.push((await c.next()).value);
    assert.deepEqual(values, [42, 43, 44, 45, 46]);
    assert.equal(text(await c.send('GET', 'q')), '$2\r\n46\r\n');
  } finally { await ctx.close(); }
});
