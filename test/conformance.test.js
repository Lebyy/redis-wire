import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.js';
import {
  loadSessions, loadGolden, runSession, compareSession, parseRedisUrl, GOLDEN_DIR,
} from '../src/conformance.js';

const sessions = loadSessions();

test('golden transcripts exist and were captured from a real redis-server', () => {
  assert.ok(sessions.length >= 44);
  for (const session of sessions) {
    const golden = loadGolden(session.name);
    assert.equal(golden.name, session.name);
    assert.match(golden.captured_from, /^redis-server \d+\.\d+\.\d+/);
    assert.equal(golden.steps.length, session.steps.length);
  }
});

test('every golden session matches byte-for-byte against redis-wire', async () => {
  const server = await createServer().listen(0);
  try {
    let steps = 0;
    for (const session of sessions) {
      const golden = loadGolden(session.name);
      const actual = await runSession(server.port, session);
      const failures = compareSession(session, golden.steps, actual);
      assert.deepEqual(failures, [], `session ${session.name} mismatches`);
      steps += session.steps.filter((s) => !s.noWait).length;
    }
    assert.ok(steps >= 1250, `expected at least 1250 compared steps, got ${steps}`);
  } finally {
    await server.close();
  }
});

test('live differential against a real redis-server when REDIS_URL is set', { skip: !process.env.REDIS_URL }, async () => {
  const redis = parseRedisUrl(process.env.REDIS_URL);
  const server = await createServer().listen(0);
  try {
    for (const session of sessions) {
      const expected = await runSession(redis.port, session, { host: redis.host });
      const actual = await runSession(server.port, session);
      const failures = compareSession(session, expected, actual);
      assert.deepEqual(failures, [], `live diff failed for session ${session.name}`);
    }
  } finally {
    await server.close();
  }
});

test('harness catches a wrong byte', () => {
  const session = sessions[0];
  const golden = loadGolden(session.name);
  const tampered = [...golden.steps];
  tampered[0] = '+NOPE\r\n';
  const failures = compareSession(session, tampered, golden.steps);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].step, 0);
});

test('HELLO normalisation ignores version/id/modules but not the rest', async () => {
  const server = await createServer().listen(0);
  try {
    const session = sessions.find((s) => s.name === 'resp3-types');
    const golden = loadGolden(session.name);
    const actual = await runSession(server.port, session);
    const helloStep = session.steps.findIndex((s) => s.normalize === 'hello');
    const fake = [...golden.steps];
    fake[helloStep] = fake[helloStep].replace('$6\r\n8.12.2', '$5\r\n9.9.9');
    assert.deepEqual(compareSession(session, fake, actual), [], 'version is normalised');
    const badProto = [...golden.steps];
    badProto[helloStep] = badProto[helloStep].replace('proto\r\n:3', 'proto\r\n:2');
    assert.equal(compareSession(session, badProto, actual).length, 1, 'proto is not normalised');
  } finally {
    await server.close();
  }
});

void GOLDEN_DIR;
