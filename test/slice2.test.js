import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';
import { globMatch } from '../src/glob.js';

/* --------------------------------------------------------------- glob */

test('glob: *, ?, ranges, negated classes, escapes', () => {
  assert.equal(globMatch('*', 'anything'), true);
  assert.equal(globMatch('k?', 'k1'), true);
  assert.equal(globMatch('k?', 'k10'), false);
  assert.equal(globMatch('k[0-9]', 'k7'), true);
  assert.equal(globMatch('k[0-9]', 'ka'), false);
  assert.equal(globMatch('k[^0-9]', 'ka'), true);
  assert.equal(globMatch('k[^0-9]', 'k7'), false);
  assert.equal(globMatch('news*', 'news'), true);
  assert.equal(globMatch('news*', 'news:tech'), true);
  assert.equal(globMatch('news*', 'other'), false);
  assert.equal(globMatch('a\\*b', 'a*b'), true);
  assert.equal(globMatch('a\\*b', 'axb'), false);
  assert.equal(globMatch('h?llo', 'hello'), true);
  assert.equal(globMatch('h*llo', 'hllo'), true);
});

/* ------------------------------------------------------- transactions */

test('MULTI queues commands and EXEC runs them in order in one reply', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('MULTI')), '+OK\r\n');
    assert.equal(text(await c.send('SET', 'a', '1')), '+QUEUED\r\n');
    assert.equal(text(await c.send('INCR', 'a')), '+QUEUED\r\n');
    assert.equal(text(await c.send('GET', 'a')), '+QUEUED\r\n');
    // queued commands must not have run yet
    assert.equal(text(await c.send('EXEC')), '*3\r\n+OK\r\n:2\r\n$1\r\n2\r\n');
    assert.equal(text(await c.send('GET', 'a')), '$1\r\n2\r\n');
  } finally { await ctx.close(); }
});

test('DISCARD drops the queue; EXEC/DISCARD without MULTI error', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('EXEC')), '-ERR EXEC without MULTI\r\n');
    assert.equal(text(await c.send('DISCARD')), '-ERR DISCARD without MULTI\r\n');
    await c.send('MULTI');
    await c.send('SET', 'b', '1');
    assert.equal(text(await c.send('DISCARD')), '+OK\r\n');
    assert.equal(text(await c.send('GET', 'b')), '$-1\r\n');
  } finally { await ctx.close(); }
});

test('nested MULTI errors but leaves the transaction usable', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('MULTI');
    assert.equal(text(await c.send('MULTI')), '-ERR MULTI calls can not be nested\r\n');
    assert.equal(text(await c.send('SET', 'x', '1')), '+QUEUED\r\n');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');
    assert.equal(text(await c.send('GET', 'x')), '$1\r\n1\r\n');
  } finally { await ctx.close(); }
});

test('queue-time errors abort EXEC with EXECABORT and drop the queue', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('MULTI');
    assert.equal(text(await c.send('BADCMD', 'x')), "-ERR unknown command 'BADCMD', with args beginning with: 'x' \r\n");
    assert.equal(text(await c.send('SET', 'd', '1')), '+QUEUED\r\n');
    assert.equal(text(await c.send('EXEC')), '-EXECABORT Transaction discarded because of previous errors.\r\n');
    assert.equal(text(await c.send('GET', 'd')), '$-1\r\n');

    await c.send('MULTI');
    assert.equal(text(await c.send('GET')), "-ERR wrong number of arguments for 'get' command\r\n");
    assert.equal(text(await c.send('EXEC')), '-EXECABORT Transaction discarded because of previous errors.\r\n');
  } finally { await ctx.close(); }
});

test('runtime errors inside EXEC are reply elements and do not abort later commands', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('MULTI');
    await c.send('SET', 'f', 'x');
    assert.equal(text(await c.send('LPOP', 'f')), '+QUEUED\r\n');
    assert.equal(text(await c.send('INCR', 'f')), '+QUEUED\r\n');
    assert.equal(text(await c.send('SET', 'after', 'ok')), '+QUEUED\r\n');
    assert.equal(
      text(await c.send('EXEC')),
      '*4\r\n+OK\r\n-WRONGTYPE Operation against a key holding the wrong kind of value\r\n-ERR value is not an integer or out of range\r\n+OK\r\n',
    );
    assert.equal(text(await c.send('GET', 'after')), '$2\r\nok\r\n');
  } finally { await ctx.close(); }
});

/* --------------------------------------------------------------- scan */

test('SCAN pages through the keyspace with an opaque cursor and ends at 0', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    for (let i = 0; i < 5; i++) await c.send('SET', `key${i}`, String(i));
    const seen = [];
    let cursor = '0';
    let rounds = 0;
    do {
      const frame = await c.send('SCAN', cursor, 'COUNT', '2');
      const [nextCursor, keys] = frame.value;
      cursor = nextCursor.value;
      for (const k of keys.value) seen.push(k.value);
      rounds += 1;
    } while (cursor !== '0' && rounds < 10);
    assert.equal(cursor, '0');
    assert.deepEqual(seen.sort(), ['key0', 'key1', 'key2', 'key3', 'key4']);
    assert.equal(rounds, 3);
  } finally { await ctx.close(); }
});

test('SCAN honours MATCH globs and TYPE, and validates its arguments', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SET', 'k1', 'a');
    await c.send('SET', 'k2', 'b');
    await c.send('HSET', 'h', 'f', '1');
    await c.send('RPUSH', 'l', 'x');

    assert.equal(text(await c.send('SCAN', '0', 'MATCH', 'k?')), '*2\r\n$1\r\n0\r\n*2\r\n$2\r\nk1\r\n$2\r\nk2\r\n');
    assert.equal(text(await c.send('SCAN', '0', 'MATCH', 'k[1]')), '*2\r\n$1\r\n0\r\n*1\r\n$2\r\nk1\r\n');
    assert.equal(text(await c.send('SCAN', '0', 'MATCH', 'nope*')), '*2\r\n$1\r\n0\r\n*0\r\n');
    assert.equal(text(await c.send('SCAN', '0', 'TYPE', 'hash')), '*2\r\n$1\r\n0\r\n*1\r\n$1\r\nh\r\n');
    assert.equal(text(await c.send('SCAN', '0', 'TYPE', 'list')), '*2\r\n$1\r\n0\r\n*1\r\n$1\r\nl\r\n');
    assert.equal(text(await c.send('SCAN', '0', 'TYPE', 'string', 'MATCH', 'k1')), '*2\r\n$1\r\n0\r\n*1\r\n$2\r\nk1\r\n');
    assert.equal(text(await c.send('SCAN', 'abc')), '-ERR invalid cursor\r\n');
    assert.equal(text(await c.send('SCAN', '0', 'COUNT', '0')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('SCAN', '0', 'COUNT', 'abc')), '-ERR value is not an integer or out of range\r\n');
    assert.equal(text(await c.send('SCAN', '0', 'BOGUS')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('SCAN', '999')), '*2\r\n$1\r\n0\r\n*0\r\n');
  } finally { await ctx.close(); }
});

/* ------------------------------------------------------------ floats */

test('INCRBYFLOAT formats, creates, errors, and preserves TTL', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SET', 'f', '10.5');
    assert.equal(text(await c.send('INCRBYFLOAT', 'f', '0.25')), '$5\r\n10.75\r\n');
    assert.equal(text(await c.send('INCRBYFLOAT', 'f', '1')), '$5\r\n11.75\r\n');
    await c.send('SET', 'g', '5');
    assert.equal(text(await c.send('INCRBYFLOAT', 'g', '2.5e2')), '$3\r\n255\r\n');
    await c.send('SET', 'z', '0');
    await c.send('INCRBYFLOAT', 'z', '0.1');
    assert.equal(text(await c.send('INCRBYFLOAT', 'z', '0.2')), '$3\r\n0.3\r\n');
    assert.equal(text(await c.send('INCRBYFLOAT', 'new', '1.5')), '$3\r\n1.5\r\n');
    assert.equal(text(await c.send('GET', 'new')), '$3\r\n1.5\r\n');
    await c.send('SET', 'n', '-3.5');
    assert.equal(text(await c.send('INCRBYFLOAT', 'n', '1')), '$4\r\n-2.5\r\n');
    await c.send('SET', 'big', '1e15');
    assert.equal(text(await c.send('INCRBYFLOAT', 'big', '1')), '$16\r\n1000000000000001\r\n');

    await c.send('SET', 's', 'abc');
    assert.equal(text(await c.send('INCRBYFLOAT', 's', '1')), '-ERR value is not a valid float\r\n');
    assert.equal(text(await c.send('INCRBYFLOAT', 'f', 'abc')), '-ERR value is not a valid float\r\n');
    await c.send('SET', 'inf', 'inf');
    assert.equal(text(await c.send('INCRBYFLOAT', 'inf', '1')), '-ERR increment would produce NaN or Infinity\r\n');
    assert.equal(text(await c.send('INCRBYFLOAT', 'f', 'inf')), '-ERR increment would produce NaN or Infinity\r\n');

    await c.send('SET', 'ttl', '1.5', 'EX', '100');
    await c.send('INCRBYFLOAT', 'ttl', '0.5');
    assert.equal(text(await c.send('GET', 'ttl')), '$1\r\n2\r\n');
    assert.equal(text(await c.send('TTL', 'ttl')), ':100\r\n');

    await c.send('HSET', 'h', 'f', '1');
    assert.equal(text(await c.send('INCRBYFLOAT', 'h', '1')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

/* ------------------------------------------------------ pattern pub/sub */

test('PSUBSCRIBE counts total subscriptions; PUNSUBSCRIBE leaves channels alone', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('PSUBSCRIBE', 'news*')), '*3\r\n$10\r\npsubscribe\r\n$5\r\nnews*\r\n:1\r\n');
    assert.equal(text(await c.send('SUBSCRIBE', 'news')), '*3\r\n$9\r\nsubscribe\r\n$4\r\nnews\r\n:2\r\n');
    assert.equal(text(await c.send('UNSUBSCRIBE', 'news')), '*3\r\n$11\r\nunsubscribe\r\n$4\r\nnews\r\n:1\r\n');
    assert.equal(text(await c.send('PUNSUBSCRIBE', 'news*')), '*3\r\n$12\r\npunsubscribe\r\n$5\r\nnews*\r\n:0\r\n');
    assert.equal(text(await c.send('PUNSUBSCRIBE')), '*3\r\n$12\r\npunsubscribe\r\n$-1\r\n:0\r\n');
  } finally { await ctx.close(); }
});

test('pattern subscribers get pmessage; fan-out counts each delivery', async () => {
  const ctx = await start();
  const sub = await ctx.client();
  const pub = await ctx.client();
  try {
    await sub.send('PSUBSCRIBE', 'news*');
    await sub.send('SUBSCRIBE', 'news');
    assert.equal(text(await pub.send('PUBLISH', 'news', 'hello')), ':2\r\n');
    assert.equal(text(await sub.next()), '*3\r\n$7\r\nmessage\r\n$4\r\nnews\r\n$5\r\nhello\r\n');
    assert.equal(text(await sub.next()), '*4\r\n$8\r\npmessage\r\n$5\r\nnews*\r\n$4\r\nnews\r\n$5\r\nhello\r\n');

    assert.equal(text(await pub.send('PUBLISH', 'other', 'x')), ':0\r\n');

    await sub.send('UNSUBSCRIBE', 'news');
    assert.equal(text(await pub.send('PUBLISH', 'news', 'still')), ':1\r\n');
    const pm = await sub.next();
    assert.match(pm.raw.toString('utf8'), /^\*4\r\n\$8\r\npmessage\r\n/);

    assert.equal(text(await sub.send('PUNSUBSCRIBE', 'news*')), '*3\r\n$12\r\npunsubscribe\r\n$5\r\nnews*\r\n:0\r\n');
    assert.equal(text(await pub.send('PUBLISH', 'news', 'nobody')), ':0\r\n');
    assert.equal(text(await sub.send('PING')), '+PONG\r\n');
  } finally { await ctx.close(); }
});

test('RESP3 pattern pub/sub uses push frames and allows PUBLISH while subscribed', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('HELLO', '3');
    assert.equal(text(await c.send('PSUBSCRIBE', 'ev*')), '>3\r\n$10\r\npsubscribe\r\n$3\r\nev*\r\n:1\r\n');
    assert.equal(text(await c.send('PUBLISH', 'ev:1', 'hi')), ':1\r\n');
    assert.equal(text(await c.next()), '>4\r\n$8\r\npmessage\r\n$3\r\nev*\r\n$4\r\nev:1\r\n$2\r\nhi\r\n');
    assert.equal(text(await c.send('PUNSUBSCRIBE', 'ev*')), '>3\r\n$12\r\npunsubscribe\r\n$3\r\nev*\r\n:0\r\n');
    assert.equal(text(await c.send('PUBLISH', 'ev:1', 'x')), ':0\r\n');
    assert.equal(text(await c.send('PING')), '+PONG\r\n');
  } finally { await ctx.close(); }
});

test('multiple patterns: overlapping matches deliver once per pattern', async () => {
  const ctx = await start();
  const sub = await ctx.client();
  const pub = await ctx.client();
  try {
    await sub.send('PSUBSCRIBE', 'a*', 'ab*');
    assert.equal(text(await sub.next()), '*3\r\n$10\r\npsubscribe\r\n$3\r\nab*\r\n:2\r\n');
    assert.equal(text(await pub.send('PUBLISH', 'abc', 'm')), ':2\r\n');
    const f1 = await sub.next();
    const f2 = await sub.next();
    assert.match(f1.raw.toString('utf8'), /\$8\r\npmessage\r\n\$2\r\na\*/);
    assert.match(f2.raw.toString('utf8'), /\$8\r\npmessage\r\n\$3\r\nab\*/);
    await sub.send('PUNSUBSCRIBE');
    assert.equal(text(await pub.send('PUBLISH', 'abc', 'm')), ':0\r\n');
  } finally { await ctx.close(); }
});
