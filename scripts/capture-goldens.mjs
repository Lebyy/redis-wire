#!/usr/bin/env node
// Capture goldens from a real redis-server.
//   node scripts/capture-goldens.mjs --redis redis://127.0.0.1:6399

import fs from 'node:fs';
import path from 'node:path';
import { loadSessions, runSession, GOLDEN_DIR, parseRedisUrl } from '../src/conformance.js';

const args = process.argv.slice(2);
const flag = args.indexOf('--redis');
const url = flag >= 0 ? args[flag + 1] : process.env.REDIS_URL;
if (!url) {
  console.error('usage: node scripts/capture-goldens.mjs --redis redis://host:port');
  process.exit(2);
}
const { host, port } = parseRedisUrl(url);
const sessions = loadSessions();
fs.mkdirSync(GOLDEN_DIR, { recursive: true });

let capturedFrom = null;
for (const session of sessions) {
  const steps = await runSession(port, session, { host });
  if (capturedFrom === null) {
    // Identify the server from the first INFO reply captured in this run.
    const saved = session;
    const info = await runSession(port, { name: 'info', connections: 1, steps: [
      { conn: 0, cmd: ['INFO', 'server'] },
    ] }, { host });
    const version = /redis_version:([^\r\n]+)/.exec(info[0] ?? '')?.[1] ?? 'unknown';
    capturedFrom = `redis-server ${version} (captured ${new Date().toISOString()})`;
  }
  const file = path.join(GOLDEN_DIR, `${session.name}.json`);
  fs.writeFileSync(file, `${JSON.stringify({
    name: session.name,
    captured_at: new Date().toISOString(),
    captured_from: capturedFrom,
    steps,
  }, null, 2)}\n`);
  console.log(`captured ${session.name}: ${steps.filter((s) => s !== null).length} replies -> ${path.relative(process.cwd(), file)}`);
}
