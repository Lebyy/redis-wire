// Conformance harness: replay scripted sessions and compare raw reply bytes.
//
// Expected transcripts come from one of two places:
//   - conformance/golden/<session>.json  (captured once from a real redis-server)
//   - a live redis-server, when REDIS_URL (or --redis) is provided

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from './client.js';
import { parseBuffer } from './resp.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GOLDEN_DIR = path.join(ROOT, 'conformance', 'golden');

export function loadSessions(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, 'conformance', 'sessions.json'), 'utf8')).sessions;
}

export function loadGolden(name, dir = GOLDEN_DIR) {
  return JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8'));
}

/** Replay one session against a RESP server; returns raw reply text per step. */
export async function runSession(port, session, { host = '127.0.0.1' } = {}) {
  const clients = [];
  for (let i = 0; i < session.connections; i++) clients.push(await connect({ port, host }));
  const out = [];
  try {
    for (const step of session.steps) {
      const client = clients[step.conn];
      if (!client) throw new Error(`session ${session.name}: no connection ${step.conn}`);
      if (step.read) {
        const frame = await client.next();
        out.push(frame.raw.toString('utf8'));
      } else if (step.noWait) {
        client.write(...step.cmd);
        out.push(null);
      } else {
        const frame = await client.send(...step.cmd);
        out.push(frame.raw.toString('utf8'));
      }
    }
  } finally {
    for (const client of clients) {
      try { await client.close(); } catch { /* already closed */ }
    }
  }
  return out;
}

/* ---------------------------------------------------- HELLO normalisation */

function frameToJs(frame) {
  switch (frame.type) {
    case 'simple':
    case 'bulk':
      return frame.value;
    case 'integer':
      return Number(frame.value);
    case 'array':
      return (frame.value ?? []).map(frameToJs);
    case 'map':
      return Object.fromEntries((frame.value ?? []).map(([k, v]) => [frameToJs(k), frameToJs(v)]));
    case 'null':
      return null;
    default:
      return frame.value;
  }
}

/**
 * HELLO replies carry server-specific metadata (version, connection id and
 * the list of loaded modules). Those three fields are normalised; every other
 * field and every other step in a session is compared byte-for-byte.
 */
export function normalizeHello(raw) {
  const { frames } = parseBuffer(Buffer.from(raw, 'utf8'));
  const frame = frames[0];
  if (!frame || frame.type !== 'map') return { type: frame?.type ?? 'none', value: raw };
  const obj = frameToJs(frame);
  return {
    server: obj.server,
    version: '*',
    proto: obj.proto,
    id: 0,
    mode: obj.mode,
    role: obj.role,
    modules: [],
  };
}

/* --------------------------------------------------------------- compare */

export function compareSession(session, expected, actual) {
  const failures = [];
  if (expected.length !== actual.length) {
    failures.push({ step: -1, reason: `step count ${actual.length} != ${expected.length}` });
    return failures;
  }
  for (let i = 0; i < session.steps.length; i++) {
    const step = session.steps[i];
    if (step.noWait) continue;
    const exp = expected[i];
    const act = actual[i];
    if (step.normalize === 'hello') {
      const a = JSON.stringify(normalizeHello(act));
      const b = JSON.stringify(normalizeHello(exp));
      if (a !== b) {
        failures.push({
          step: i,
          command: step.cmd ?? ['<read>'],
          normalized: true,
          expected: exp,
          actual: act,
          why: 'HELLO reply differs after version/id/modules normalisation',
        });
      }
      continue;
    }
    if (exp !== act) {
      failures.push({ step: i, command: step.cmd ?? ['<read>'], expected: exp, actual: act });
    }
  }
  return failures;
}

/** Run every session against our port and diff against goldens or a live redis. */
export async function runConformance({ port, host = '127.0.0.1', redis = null, root = ROOT }) {
  const sessions = loadSessions(root);
  const results = [];
  for (const session of sessions) {
    const actual = await runSession(port, session, { host });
    let expected;
    let target;
    if (redis) {
      expected = await runSession(redis.port, session, { host: redis.host });
      target = `live redis at ${redis.host}:${redis.port}`;
    } else {
      const golden = loadGolden(session.name, path.join(root, 'conformance', 'golden'));
      expected = golden.steps;
      target = golden.captured_from;
    }
    const failures = compareSession(session, expected, actual);
    const checked = session.steps.filter((s) => !s.noWait).length;
    results.push({
      name: session.name,
      target,
      steps: checked,
      pass: failures.length === 0,
      failures: failures.slice(0, 5),
      failureCount: failures.length,
    });
  }
  return {
    generatedAt: new Date().toISOString(),
    target: redis ? 'live redis' : 'recorded golden transcripts',
    results,
    totals: {
      sessions: results.length,
      passed: results.filter((r) => r.pass).length,
      failed: results.filter((r) => !r.pass).length,
      steps: results.reduce((n, r) => n + r.steps, 0),
    },
  };
}

export function parseRedisUrl(url) {
  const u = new URL(url);
  return { host: u.hostname || '127.0.0.1', port: Number(u.port || 6379) };
}
