#!/usr/bin/env node
import { createServer } from '../src/server.js';

const args = process.argv.slice(2);
const get = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const port = Number(get('--port', process.env.PORT ?? 6379));
const host = get('--host', process.env.HOST ?? '127.0.0.1');

const server = await createServer().listen(port, host);
console.log(`redis-wire listening on redis://${host}:${server.port}`);
const stop = async () => { await server.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
