import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encode, parseBuffer, encodeCommand, frameToArgs, ProtocolError,
  Simple, Err, Bulk, Int, BoolV, DoubleV, NullV, Arr, MapV, SetV, PushV, Verbatim, BigNum,
} from '../src/resp.js';

const s = (buf) => buf.toString('utf8');

test('encoder: RESP2 scalar types', () => {
  assert.equal(s(encode(Simple('OK'), 2)), '+OK\r\n');
  assert.equal(s(encode(Err('ERR nope'), 2)), '-ERR nope\r\n');
  assert.equal(s(encode(Bulk('v'), 2)), '$1\r\nv\r\n');
  assert.equal(s(encode(Int(42), 2)), ':42\r\n');
  assert.equal(s(encode(Int(9223372036854775806n), 2)), ':9223372036854775806\r\n');
  assert.equal(s(encode(NullV('bulk'), 2)), '$-1\r\n');
  assert.equal(s(encode(NullV('array'), 2)), '*-1\r\n');
});

test('encoder: RESP3 scalar types', () => {
  assert.equal(s(encode(NullV('bulk'), 3)), '_\r\n');
  assert.equal(s(encode(NullV('array'), 3)), '_\r\n');
  assert.equal(s(encode(BoolV(true), 3)), '#t\r\n');
  assert.equal(s(encode(BoolV(false), 3)), '#f\r\n');
  assert.equal(s(encode(BoolV(true), 2)), ':1\r\n');
  assert.equal(s(encode(DoubleV(1.5), 3)), ',1.5\r\n');
  assert.equal(s(encode(DoubleV(1.5), 2)), '$3\r\n1.5\r\n');
  assert.equal(s(encode(BigNum('123456789012345678901234567890'), 3)), '(123456789012345678901234567890\r\n');
});

test('encoder: aggregate types differ by protocol', () => {
  const map = MapV([[Bulk('a'), Int(1)], [Bulk('b'), Bulk('x')]]);
  assert.equal(s(encode(map, 3)), '%2\r\n$1\r\na\r\n:1\r\n$1\r\nb\r\n$1\r\nx\r\n');
  assert.equal(s(encode(map, 2)), '*4\r\n$1\r\na\r\n:1\r\n$1\r\nb\r\n$1\r\nx\r\n');

  const set = SetV([Bulk('x'), Bulk('y')]);
  assert.equal(s(encode(set, 3)), '~2\r\n$1\r\nx\r\n$1\r\ny\r\n');
  assert.equal(s(encode(set, 2)), '*2\r\n$1\r\nx\r\n$1\r\ny\r\n');

  const push = PushV([Bulk('message'), Bulk('ch'), Bulk('hi')]);
  assert.equal(s(encode(push, 3)), '>3\r\n$7\r\nmessage\r\n$2\r\nch\r\n$2\r\nhi\r\n');
  assert.equal(s(encode(push, 2)), '*3\r\n$7\r\nmessage\r\n$2\r\nch\r\n$2\r\nhi\r\n');

  assert.equal(s(encode(Verbatim('txt', 'hi'), 3)), '=6\r\ntxt:hi\r\n');
  assert.equal(s(encode(Verbatim('txt', 'hi'), 2)), '$2\r\nhi\r\n');
});

test('parser: complete frames and incremental feeding', () => {
  const payload = Buffer.concat([
    encode(Simple('PONG'), 2),
    encode(Int(7), 2),
    encode(Bulk('hello'), 2),
    encode(NullV('bulk'), 2),
    encode(Arr([Int(1), Bulk('two')]), 2),
  ]);
  const { frames, rest } = parseBuffer(payload);
  assert.equal(frames.length, 5);
  assert.equal(rest.length, 0);
  assert.equal(frames[0].value, 'PONG');
  assert.equal(frames[1].value, 7);
  assert.equal(frames[2].value, 'hello');
  assert.equal(frames[3].value, null);
  assert.deepEqual(frames[4].value.map((f) => f.value), [1, 'two']);

  // Feed one byte at a time: only the final byte completes the last frame.
  let seen = 0;
  let buf = Buffer.alloc(0);
  for (const byte of payload) {
    buf = Buffer.concat([buf, Buffer.from([byte])]);
    const out = parseBuffer(buf);
    seen += out.frames.length;
    buf = out.rest;
  }
  assert.equal(seen, 5);
  assert.equal(buf.length, 0);
});

test('parser: RESP3 map, set, push, bool, double, null, verbatim', () => {
  const raw = Buffer.from(
    '%1\r\n$1\r\nk\r\n:1\r\n'
    + '~1\r\n$1\r\nm\r\n'
    + '>3\r\n$7\r\nmessage\r\n$2\r\nch\r\n$2\r\nhi\r\n'
    + '#t\r\n,f\r\n'.replace(',f', ',1.5')
    + '_\r\n'
    + '=6\r\ntxt:hi\r\n',
  );
  const { frames } = parseBuffer(raw);
  assert.equal(frames.length, 7);
  assert.equal(frames[0].type, 'map');
  assert.equal(frames[0].value[0][1].value, 1);
  assert.equal(frames[1].type, 'set');
  assert.equal(frames[2].type, 'push');
  assert.equal(frames[3].value, true);
  assert.equal(frames[4].value, 1.5);
  assert.equal(frames[5].type, 'null');
  assert.equal(frames[6].value, 'hi');
});

test('parser: binary-safe bulk strings', () => {
  const bin = Buffer.from([0, 1, 13, 10, 255, 254]);
  const raw = encode(Bulk(bin), 2);
  const { frames } = parseBuffer(raw);
  assert.equal(frames[0].value, bin.toString('utf8'));
  assert.equal(frames[0].raw.length, raw.length);
});

test('parser: rejects unknown type byte', () => {
  assert.throws(() => parseBuffer(Buffer.from('?\r\n')), ProtocolError);
});

test('encodeCommand + frameToArgs round-trip', () => {
  const cmd = encodeCommand(['SET', 'key', 'va lue']);
  const { frames } = parseBuffer(cmd);
  assert.deepEqual(frameToArgs(frames[0]), ['SET', 'key', 'va lue']);
  assert.equal(frameToArgs({ type: 'simple', value: 'x' }), null);
});
