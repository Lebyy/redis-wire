import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';

/* --------------------------------------------------------------- WATCH */

test('WATCH: a write from another client makes EXEC return nil and drops the queue', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'w', '1');
    assert.equal(text(await c.send('WATCH', 'w')), '+OK\r\n');
    await other.send('SET', 'w', '2');
    await c.send('MULTI');
    await c.send('SET', 'a', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');
    assert.equal(text(await c.send('GET', 'a')), '$-1\r\n');
    assert.equal(text(await c.send('GET', 'w')), '$1\r\n2\r\n');
  } finally { await ctx.close(); }
});

test('WATCH: cleared by EXEC and by a successful DISCARD, but not by a failed DISCARD', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'w', '1');
    await c.send('WATCH', 'w');
    await other.send('SET', 'w', '2');
    await c.send('MULTI');
    await c.send('SET', 'a', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');
    // watch is gone after EXEC
    await other.send('SET', 'w', '3');
    await c.send('MULTI');
    await c.send('SET', 'b', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');
    assert.equal(text(await c.send('GET', 'b')), '$1\r\n1\r\n');

    // a successful DISCARD also clears watched keys
    await c.send('SET', 'k', '1');
    await c.send('WATCH', 'k');
    await other.send('SET', 'k', '2');
    await c.send('MULTI');
    assert.equal(text(await c.send('DISCARD')), '+OK\r\n');
    await c.send('MULTI');
    await c.send('SET', 'x', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');

    // DISCARD without MULTI errors and keeps the watch
    await c.send('SET', 'y', '1');
    await c.send('WATCH', 'y');
    await other.send('SET', 'y', '2');
    assert.equal(text(await c.send('DISCARD')), '-ERR DISCARD without MULTI\r\n');
    await c.send('MULTI');
    await c.send('SET', 'z', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');
    assert.equal(text(await c.send('GET', 'z')), '$-1\r\n');
  } finally { await ctx.close(); }
});

test('WATCH: UNWATCH clears; watching a missing key aborts only if it is created', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'w', '1');
    await c.send('WATCH', 'w');
    await other.send('SET', 'w', '2');
    assert.equal(text(await c.send('UNWATCH')), '+OK\r\n');
    await c.send('MULTI');
    await c.send('SET', 'a', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');

    await c.send('WATCH', 'nokey');
    await other.send('SET', 'nokey', 'x');
    await c.send('MULTI');
    await c.send('SET', 'b', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    await c.send('WATCH', 'nope2');
    await c.send('MULTI');
    await c.send('SET', 'd', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');
  } finally { await ctx.close(); }
});

test('WATCH: own write outside MULTI aborts; multi-key watch aborts on either key', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'w', '1');
    await c.send('WATCH', 'w');
    await c.send('SET', 'w', '5'); // self, outside MULTI
    await c.send('MULTI');
    await c.send('SET', 'f', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    await c.send('WATCH', 'k1', 'k2');
    await other.send('SET', 'k2', '9');
    await c.send('MULTI');
    await c.send('SET', 'g', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');
  } finally { await ctx.close(); }
});

test('WATCH: no-op writes do not abort; errors abort with EXECABORT before the watch check', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'existk', '1');
    await c.send('WATCH', 'existk', 'nope3');
    assert.equal(text(await other.send('SET', 'existk', '2', 'NX')), '$-1\r\n');
    assert.equal(text(await other.send('DEL', 'nope3')), ':0\r\n');
    await c.send('MULTI');
    await c.send('SET', 'j', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');

    // watch touched AND a queue-time error: EXECABORT wins over the nil reply
    await c.send('WATCH', 'existk');
    await other.send('SET', 'existk', '3');
    await c.send('MULTI');
    await c.send('BADCMD');
    await c.send('SET', 'q', '1');
    assert.equal(text(await c.send('EXEC')), '-EXECABORT Transaction discarded because of previous errors.\r\n');
    assert.equal(text(await c.send('GET', 'q')), '$-1\r\n');
  } finally { await ctx.close(); }
});

test('WATCH: inside MULTI errors without aborting; UNWATCH inside MULTI is queued', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('MULTI');
    assert.equal(text(await c.send('WATCH', 'w')), '-ERR WATCH inside MULTI is not allowed\r\n');
    await c.send('SET', 'g', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');

    await c.send('MULTI');
    assert.equal(text(await c.send('UNWATCH')), '+QUEUED\r\n');
    assert.equal(text(await c.send('SET', 'h', '1')), '+QUEUED\r\n');
    assert.equal(text(await c.send('EXEC')), '*2\r\n+OK\r\n+OK\r\n');

    assert.equal(text(await c.send('WATCH')), "-ERR wrong number of arguments for 'watch' command\r\n");
    assert.equal(text(await c.send('UNWATCH', 'x')), "-ERR wrong number of arguments for 'unwatch' command\r\n");
  } finally { await ctx.close(); }
});

test('WATCH: RESP3 nil EXEC is the RESP3 null frame', async () => {
  const ctx = await start();
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'kw', '1');
    await c.send('HELLO', '3');
    await c.send('WATCH', 'kw');
    await other.send('SET', 'kw', '2');
    await c.send('MULTI');
    await c.send('SET', 'rr', '1');
    assert.equal(text(await c.send('EXEC')), '_\r\n');
    assert.equal(text(await c.send('GET', 'rr')), '_\r\n');
  } finally { await ctx.close(); }
});

test('WATCH: lazy expiry and active-expiry ticks both invalidate a watch', async () => {
  let now = 10_000;
  const ctx = await start({ now: () => now });
  const c = await ctx.client();
  const other = await ctx.client();
  try {
    await c.send('SET', 'ttlkey', 'v', 'PX', '100');
    await c.send('WATCH', 'ttlkey');
    now += 500;
    // lazy path: a read from another client drops the expired key and touches it
    assert.equal(text(await other.send('GET', 'ttlkey')), '$-1\r\n');
    await c.send('MULTI');
    await c.send('SET', 'a', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    // active path: no read at all, just an expiry tick
    await c.send('SET', 'ttl2', 'v', 'PX', '100');
    await c.send('WATCH', 'ttl2');
    await c.send('SET', 'safe', 'stay');
    now += 500;
    assert.equal(ctx.server.expireTick(), 1);
    await c.send('MULTI');
    await c.send('SET', 'b', '1');
    assert.equal(text(await c.send('EXEC')), '*-1\r\n');

    // a watched key that never expires does not abort
    await c.send('WATCH', 'safe');
    await c.send('MULTI');
    await c.send('SET', 'c', '1');
    assert.equal(text(await c.send('EXEC')), '*1\r\n+OK\r\n');
  } finally { await ctx.close(); }
});

/* -------------------------------------------------------- HSCAN / SSCAN */

test('HSCAN: small hash returns everything in one call, honours MATCH and NOVALUES', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('HSET', 'h', 'f1', 'v1', 'f2', '2', 'f3', '3');
    assert.equal(
      text(await c.send('HSCAN', 'h', '0')),
      '*2\r\n$1\r\n0\r\n*6\r\n$2\r\nf1\r\n$2\r\nv1\r\n$2\r\nf2\r\n$1\r\n2\r\n$2\r\nf3\r\n$1\r\n3\r\n',
    );
    assert.equal(
      text(await c.send('HSCAN', 'h', '0', 'COUNT', '1')),
      '*2\r\n$1\r\n0\r\n*6\r\n$2\r\nf1\r\n$2\r\nv1\r\n$2\r\nf2\r\n$1\r\n2\r\n$2\r\nf3\r\n$1\r\n3\r\n',
    );
    assert.equal(text(await c.send('HSCAN', 'h', '0', 'MATCH', 'f1*')), '*2\r\n$1\r\n0\r\n*2\r\n$2\r\nf1\r\n$2\r\nv1\r\n');
    assert.equal(text(await c.send('HSCAN', 'h', '0', 'MATCH', 'zz*')), '*2\r\n$1\r\n0\r\n*0\r\n');
    assert.equal(text(await c.send('HSCAN', 'h', '0', 'NOVALUES')), '*2\r\n$1\r\n0\r\n*3\r\n$2\r\nf1\r\n$2\r\nf2\r\n$2\r\nf3\r\n');
    assert.equal(text(await c.send('HSCAN', 'missing', '0')), '*2\r\n$1\r\n0\r\n*0\r\n');
    assert.equal(text(await c.send('HSCAN', 'h', 'abc')), '-ERR invalid cursor\r\n');
    assert.equal(text(await c.send('HSCAN', 'h', '0', 'COUNT', '0')), '-ERR syntax error\r\n');
    assert.equal(text(await c.send('HSCAN', 'h', '0', 'TYPE', 'x')), '-ERR syntax error\r\n');
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('HSCAN', 'str', '0')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
  } finally { await ctx.close(); }
});

test('HSCAN: large hashes page with an opaque cursor until it returns to 0', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    const pairs = [];
    for (let i = 0; i < 200; i++) pairs.push(`f${i}`, `v${i}`);
    await c.send('HSET', 'big', ...pairs);
    const seen = [];
    let cursor = '0';
    let rounds = 0;
    do {
      const frame = await c.send('HSCAN', 'big', cursor, 'COUNT', '50');
      const [next, flat] = frame.value;
      const values = flat.value.map((x) => x.value);
      assert.ok(values.length <= 100, 'at most 50 field/value pairs per page');
      for (let i = 0; i < values.length; i += 2) seen.push(values[i]);
      cursor = next.value;
      rounds += 1;
    } while (cursor !== '0' && rounds < 10);
    assert.equal(cursor, '0');
    assert.equal(rounds, 4);
    assert.equal(seen.length, 200);
    assert.equal(new Set(seen).size, 200);

    const filtered = await c.send('HSCAN', 'big', '0', 'MATCH', 'f1?', 'COUNT', '500');
    const flat = filtered.value[1].value.map((x) => x.value);
    const names = flat.filter((_, i) => i % 2 === 0);
    assert.equal(flat.length, 20);
    assert.equal(names.length, 10);
    assert.ok(names.every((n) => /^f1\d$/.test(n)));
  } finally { await ctx.close(); }
});

test('SSCAN: integer sets are ordered and returned whole; strings page when large', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SADD', 's', '3', '1', '2');
    assert.equal(text(await c.send('SSCAN', 's', '0')), '*2\r\n$1\r\n0\r\n*3\r\n$1\r\n1\r\n$1\r\n2\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('SSCAN', 's', '0', 'COUNT', '1')), '*2\r\n$1\r\n0\r\n*3\r\n$1\r\n1\r\n$1\r\n2\r\n$1\r\n3\r\n');
    assert.equal(text(await c.send('SSCAN', 's', '0', 'MATCH', '2')), '*2\r\n$1\r\n0\r\n*1\r\n$1\r\n2\r\n');
    assert.equal(text(await c.send('SSCAN', 'missing', '0')), '*2\r\n$1\r\n0\r\n*0\r\n');
    assert.equal(text(await c.send('SSCAN', 's', 'abc')), '-ERR invalid cursor\r\n');
    assert.equal(text(await c.send('SSCAN', 's', '0', 'TYPE', 'x')), '-ERR syntax error\r\n');
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('SSCAN', 'str', '0')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');

    const members = [];
    for (let i = 0; i < 200; i++) members.push(`m${i}`);
    await c.send('SADD', 'big', ...members);
    const seen = [];
    let cursor = '0';
    let rounds = 0;
    do {
      const frame = await c.send('SSCAN', 'big', cursor, 'COUNT', '50');
      for (const m of frame.value[1].value) seen.push(m.value);
      cursor = frame.value[0].value;
      rounds += 1;
    } while (cursor !== '0' && rounds < 10);
    assert.equal(cursor, '0');
    assert.equal(rounds, 4);
    assert.equal(new Set(seen).size, 200);
  } finally { await ctx.close(); }
});

/* -------------------------------------------------------- active expiry */

test('active expiry: tick samples TTL keys, removes expired ones only, and is separate from reads', async () => {
  let now = 50_000;
  const ctx = await start({ now: () => now });
  const c = await ctx.client();
  try {
    for (let i = 0; i < 50; i++) await c.send('SET', `e${i}`, 'v', 'PX', '100');
    await c.send('SET', 'nottl', 'v');
    now += 500;

    // nobody read the keys: they are still physically present
    assert.equal(ctx.server.store.data.size, 51);

    const first = ctx.server.expireTick({ sample: 10, passes: 1 });
    assert.equal(first, 10);
    assert.equal(ctx.server.store.data.size, 41);

    const rest = ctx.server.expireTick({ sample: 10 });
    assert.equal(rest, 40);
    assert.equal(ctx.server.store.data.size, 1);
    assert.equal(text(await c.send('GET', 'nottl')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('EXISTS', 'e0')), ':0\r\n');
  } finally { await ctx.close(); }
});

test('active expiry: a live TTL key survives; a background interval tick expires keys', async () => {
  let now = 0;
  const ctx = await start({ now: () => now, activeExpiry: { intervalMs: 15 } });
  const c = await ctx.client();
  try {
    await c.send('SET', 'short', 'v', 'PX', '100');
    await c.send('SET', 'long', 'v', 'PX', '100000');
    now += 500;
    let waits = 0;
    while (ctx.server.store.data.size > 1 && waits < 60) {
      await new Promise((r) => setTimeout(r, 10));
      waits += 1;
    }
    assert.equal(ctx.server.store.data.size, 1);
    assert.equal(text(await c.send('GET', 'long')), '$1\r\nv\r\n');
    assert.equal(text(await c.send('GET', 'short')), '$-1\r\n');
  } finally { await ctx.close(); }
});

test('active expiry: only keys with a TTL are candidates and TTL-less keys last forever', async () => {
  let now = 0;
  const ctx = await start({ now: () => now });
  const c = await ctx.client();
  try {
    await c.send('MSET', 'a', '1', 'b', '2');
    await c.send('EXPIRE', 'a', '1');
    now += 5000;
    assert.equal(ctx.server.expireTick(), 1);
    assert.equal(text(await c.send('EXISTS', 'a')), ':0\r\n');
    assert.equal(text(await c.send('GET', 'b')), '$1\r\n2\r\n');
    assert.equal(ctx.server.expireTick(), 0);
  } finally { await ctx.close(); }
});
