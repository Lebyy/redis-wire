// Minimal RESP client used by tests, the golden-capture script and the
// conformance harness. Not published as an API surface of redis-wire.

import net from 'node:net';
import { parseBuffer, encodeCommand } from './resp.js';

export async function connect({ port, host = '127.0.0.1' }) {
  const socket = net.createConnection({ port, host });
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });

  let buffer = Buffer.alloc(0);
  const queue = [];
  const waiters = [];
  let closed = false;

  const pump = () => {
    while (waiters.length && queue.length) waiters.shift().resolve(queue.shift());
  };

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    const { frames, rest } = parseBuffer(buffer);
    buffer = rest;
    for (const frame of frames) queue.push(frame);
    pump();
  });
  socket.on('close', () => {
    closed = true;
    while (waiters.length) waiters.shift().reject(new Error('connection closed'));
  });
  socket.on('error', () => {});

  function next() {
    if (queue.length) return Promise.resolve(queue.shift());
    if (closed) return Promise.reject(new Error('connection closed'));
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
  }

  async function send(...args) {
    socket.write(encodeCommand(args));
    return next();
  }

  return {
    socket,
    next,
    send,
    write: (...args) => socket.write(encodeCommand(args)),
    close: () => new Promise((resolve) => {
      if (closed) return resolve();
      socket.once('close', resolve);
      socket.end();
    }),
  };
}
