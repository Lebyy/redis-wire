import test from 'node:test';
import assert from 'node:assert/strict';
import { start, text } from './helpers.js';

test('BLPOP blocks one client without stalling another, then wakes on push', async () => {
  const ctx = await start();
  const blocked = await ctx.client();
  const pusher = await ctx.client();
  try {
    blocked.write('BLPOP', 'blk', '2');
    // Give the blocked command a moment to register, then prove the other
    // connection is unaffected while the first client is waiting.
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(text(await pusher.send('PUSH' in {} ? 'PING' : 'PING')), '+PONG\r\n');
    assert.equal(text(await pusher.send('RPUSH', 'blk', 'a')), ':1\r\n');

    const reply = await blocked.next();
    assert.equal(text(reply), '*2\r\n$3\r\nblk\r\n$1\r\na\r\n');
    assert.equal(text(await pusher.send('EXISTS', 'blk')), ':0\r\n');
  } finally { await ctx.close(); }
});

test('pipelined command behind BLPOP replies after the blocking reply', async () => {
  const ctx = await start();
  const blocked = await ctx.client();
  const pusher = await ctx.client();
  try {
    blocked.write('BLPOP', 'blk', '2');
    blocked.write('PING');
    await new Promise((r) => setTimeout(r, 30));
    await pusher.send('RPUSH', 'blk', 'x');

    assert.equal(text(await blocked.next()), '*2\r\n$3\r\nblk\r\n$1\r\nx\r\n');
    assert.equal(text(await blocked.next()), '+PONG\r\n');
  } finally { await ctx.close(); }
});

test('BRPOP pops from the tail; BLPOP is FIFO across waiters', async () => {
  const ctx = await start();
  const w1 = await ctx.client();
  const w2 = await ctx.client();
  const pusher = await ctx.client();
  try {
    w1.write('BLPOP', 'q', '2');
    w2.write('BLPOP', 'q', '2');
    await new Promise((r) => setTimeout(r, 30));

    await pusher.send('RPUSH', 'q', 'first', 'second');

    assert.equal(text(await w1.next()), '*2\r\n$1\r\nq\r\n$5\r\nfirst\r\n');
    assert.equal(text(await w2.next()), '*2\r\n$1\r\nq\r\n$6\r\nsecond\r\n');

    await pusher.send('RPUSH', 'r', 'a', 'b');
    assert.equal(text(await pusher.send('BRPOP', 'r', '0.05')), '*2\r\n$1\r\nr\r\n$1\r\nb\r\n');
    assert.equal(text(await pusher.send('BLPOP', 'r', '0.05')), '*2\r\n$1\r\nr\r\n$1\r\na\r\n');
  } finally { await ctx.close(); }
});

test('BLPOP timeout returns null array (RESP2) or null (RESP3)', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    assert.equal(text(await c.send('BLPOP', 'nope', '0.05')), '*-1\r\n');
    await c.send('HELLO', '3');
    assert.equal(text(await c.send('BLPOP', 'nope', '0.05')), '_\r\n');
    assert.equal(text(await c.send('BRPOP', 'nope', '0.05')), '_\r\n');
  } finally { await ctx.close(); }
});

test('BLPOP errors: wrong type, bad timeout, negative timeout', async () => {
  const ctx = await start();
  const c = await ctx.client();
  try {
    await c.send('SET', 'str', 'v');
    assert.equal(text(await c.send('BLPOP', 'str', '0.05')), '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n');
    assert.equal(text(await c.send('BLPOP', 'k', 'abc')), '-ERR timeout is not a float or out of range\r\n');
    assert.equal(text(await c.send('BLPOP', 'k', '-1')), '-ERR timeout is negative\r\n');
    assert.equal(text(await c.send('BLPOP', 'k')), "-ERR wrong number of arguments for 'blpop' command\r\n");
  } finally { await ctx.close(); }
});

test('a timed-out waiter is cleaned up so a later push is not swallowed', async () => {
  const ctx = await start();
  const waiter = await ctx.client();
  const pusher = await ctx.client();
  try {
    assert.equal(text(await waiter.send('BLPOP', 'k', '0.05')), '*-1\r\n');
    assert.equal(text(await pusher.send('RPUSH', 'k', 'v')), ':1\r\n');
    assert.equal(text(await pusher.send('LLEN', 'k')), ':1\r\n');
    assert.equal(text(await pusher.send('LRANGE', 'k', '0', '-1')), '*1\r\n$1\r\nv\r\n');
  } finally { await ctx.close(); }
});
