import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';

test('RESP2 pub/sub: subscribe, publish from another client, unsubscribe', async () => {
  const ctx = await start();
  const sub = await ctx.client();
  const pub = await ctx.client();
  try {
    assert.equal(text(await sub.send('SUBSCRIBE', 'ch')), '*3\r\n$9\r\nsubscribe\r\n$2\r\nch\r\n:1\r\n');
    assert.equal(text(await pub.send('PUBLISH', 'ch', 'hello')), ':1\r\n');
    assert.equal(text(await sub.next()), '*3\r\n$7\r\nmessage\r\n$2\r\nch\r\n$5\r\nhello\r\n');

    assert.equal(text(await sub.send('UNSUBSCRIBE', 'ch')), '*3\r\n$11\r\nunsubscribe\r\n$2\r\nch\r\n:0\r\n');
    assert.equal(text(await pub.send('PUBLISH', 'ch', 'nobody')), ':0\r\n');
    assert.equal(text(await sub.send('PING')), '+PONG\r\n');
  } finally { await ctx.close(); }
});

test('RESP2 pub/sub: non-pubsub commands are rejected while subscribed', async () => {
  const ctx = await start();
  const sub = await ctx.client();
  try {
    await sub.send('SUBSCRIBE', 'ch');
    assert.equal(
      text(await sub.send('PUBLISH', 'ch', 'hi')),
      "-ERR Can't execute 'publish': only (P|S)SUBSCRIBE / (P|S)UNSUBSCRIBE / PING / QUIT / RESET are allowed in this context\r\n",
    );
    assert.equal(text(await sub.send('PING')), '+PONG\r\n');
    await sub.send('UNSUBSCRIBE', 'ch');
    assert.equal(text(await sub.send('SET', 'k', 'v')), '+OK\r\n');
  } finally { await ctx.close(); }
});

test('RESP3 pub/sub: push frames, and PUBLISH is allowed while subscribed', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('HELLO', '3');
    assert.equal(text(await c.send('SUBSCRIBE', 'ch')), '>3\r\n$9\r\nsubscribe\r\n$2\r\nch\r\n:1\r\n');
    assert.equal(text(await c.send('PUBLISH', 'ch', 'hey')), ':1\r\n');
    assert.equal(text(await c.next()), '>3\r\n$7\r\nmessage\r\n$2\r\nch\r\n$3\r\nhey\r\n');
    assert.equal(text(await c.send('UNSUBSCRIBE', 'ch')), '>3\r\n$11\r\nunsubscribe\r\n$2\r\nch\r\n:0\r\n');
    assert.equal(text(await c.send('PUBLISH', 'ch', 'nobody')), ':0\r\n');
  } finally { await ctx.close(); }
});

test('multiple subscribers: each receives the message once; count reflects fan-out', async () => {
  const ctx = await start();
  const a = await ctx.client();
  const b = await ctx.client();
  const pub = await ctx.client();
  try {
    await a.send('SUBSCRIBE', 'news');
    await b.send('SUBSCRIBE', 'news');
    await b.send('SUBSCRIBE', 'other');
    assert.equal(text(await pub.send('PUBLISH', 'news', 'x')), ':2\r\n');
    const msg = '*3\r\n$7\r\nmessage\r\n$4\r\nnews\r\n$1\r\nx\r\n';
    assert.equal(text(await a.next()), msg);
    assert.equal(text(await b.next()), msg);
    assert.equal(text(await b.send('UNSUBSCRIBE', 'news')), '*3\r\n$11\r\nunsubscribe\r\n$4\r\nnews\r\n:1\r\n');
    assert.equal(text(await pub.send('PUBLISH', 'news', 'y')), ':1\r\n');
    assert.equal(text(await a.next()), '*3\r\n$7\r\nmessage\r\n$4\r\nnews\r\n$1\r\ny\r\n');
  } finally { await ctx.close(); }
});

test('UNSUBSCRIBE with no channels reports count 0 with a nil channel', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('UNSUBSCRIBE')), '*3\r\n$11\r\nunsubscribe\r\n$-1\r\n:0\r\n');
  } finally { await ctx.close(); }
});
