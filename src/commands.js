// Command table. Every handler receives a context:
//   { args, client, server, protocol, store }
// and returns a reply value understood by resp.encode (or { __multi: [...] }
// when one command produces several replies, e.g. SUBSCRIBE).

import {
  Simple, Err, Bulk, Int, NullV, Arr, MapV, SetV, PushV,
} from './resp.js';
import { globMatch } from './glob.js';

export class CommandError extends Error {}

export const WRONGTYPE = 'WRONGTYPE Operation against a key holding the wrong kind of value';
export const NOT_INT = 'ERR value is not an integer or out of range';
export const SYNTAX = 'ERR syntax error';

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

export function parseInt64(text) {
  if (/^-?(0|[1-9][0-9]*)$/.test(text) === false) return null;
  const n = BigInt(text);
  if (n < INT64_MIN || n > INT64_MAX) return null;
  return n;
}

function wrongArgs(name) {
  return new CommandError(`ERR wrong number of arguments for '${name}' command`);
}

function expectString(entry) {
  if (entry.kind !== 'string') throw new CommandError(WRONGTYPE);
  return entry.value;
}

function expectHash(entry) {
  if (entry.kind !== 'hash') throw new CommandError(WRONGTYPE);
  return entry.value;
}

function expectList(entry) {
  if (entry.kind !== 'list') throw new CommandError(WRONGTYPE);
  return entry.value;
}

function expectSet(entry) {
  if (entry.kind !== 'set') throw new CommandError(WRONGTYPE);
  return entry.value;
}

/** Redis stores small all-integer sets as a sorted intset; strings stay in insertion order. */
function setMembers(setMap) {
  const members = [...setMap.keys()];
  const allInts = members.every((m) => parseInt64(m) !== null);
  if (allInts) members.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
  return members;
}

/* ------------------------------------------------------------- strings */

function ping({ args }) {
  if (args.length > 1) return Bulk(args[1]);
  return Simple('PONG');
}

function echo({ args }) {
  return Bulk(args[1]);
}

function set({ args, store }) {
  const key = args[1];
  const value = args[2];
  let exMs = null;
  let expirySet = false;
  let keepttl = false;
  let nx = false;
  let xx = false;

  for (let i = 3; i < args.length; i++) {
    const opt = args[i].toUpperCase();
    if (opt === 'NX') {
      if (xx) throw new CommandError(SYNTAX);
      nx = true;
    } else if (opt === 'XX') {
      if (nx) throw new CommandError(SYNTAX);
      xx = true;
    } else if (opt === 'EX' || opt === 'PX') {
      if (expirySet || keepttl || i + 1 >= args.length) throw new CommandError(SYNTAX);
      const n = parseInt64(args[++i]);
      if (n === null) throw new CommandError(NOT_INT);
      if (n <= 0n) throw new CommandError("ERR invalid expire time in 'set' command");
      exMs = opt === 'EX' ? Number(n) * 1000 : Number(n);
      expirySet = true;
    } else if (opt === 'KEEPTTL') {
      if (expirySet || keepttl) throw new CommandError(SYNTAX);
      keepttl = true;
    } else {
      throw new CommandError(SYNTAX);
    }
  }

  const existing = store.get(key);
  if (nx && existing) return NullV('bulk');
  if (xx && !existing) return NullV('bulk');

  let expiresAt = null;
  if (exMs !== null) expiresAt = store.now() + exMs;
  else if (keepttl && existing) expiresAt = existing.expiresAt;

  store.put(key, { kind: 'string', value, expiresAt });
  return Simple('OK');
}

function get({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return NullV('bulk');
  return Bulk(expectString(entry));
}

function del({ args, store }) {
  let n = 0;
  for (const key of args.slice(1)) if (store.del(key)) n += 1;
  return Int(n);
}

function exists({ args, store }) {
  let n = 0;
  for (const key of args.slice(1)) if (store.get(key)) n += 1;
  return Int(n);
}

function type({ args, store }) {
  const entry = store.get(args[1]);
  return Simple(entry ? entry.kind : 'none');
}

function incrByBase(ctx, delta) {
  const { args, store } = ctx;
  const key = args[1];
  const entry = store.get(key);
  let current = 0n;
  let expiresAt = null;
  if (entry) {
    const text = expectString(entry);
    const parsed = parseInt64(text);
    if (parsed === null) throw new CommandError(NOT_INT);
    current = parsed;
    expiresAt = entry.expiresAt;
  }
  const next = current + delta;
  if (next < INT64_MIN || next > INT64_MAX) {
    throw new CommandError('ERR increment or decrement would overflow');
  }
  store.put(key, { kind: 'string', value: next.toString(), expiresAt });
  return Int(next);
}

function incr(ctx) { return incrByBase(ctx, 1n); }
function decr(ctx) { return incrByBase(ctx, -1n); }

function incrby(ctx) {
  const n = parseInt64(ctx.args[2]);
  if (n === null) throw new CommandError(NOT_INT);
  return incrByBase(ctx, n);
}

function decrby(ctx) {
  const n = parseInt64(ctx.args[2]);
  if (n === null) throw new CommandError(NOT_INT);
  return incrByBase(ctx, -n);
}

function append({ args, store }) {
  const key = args[1];
  const entry = store.get(key);
  if (!entry) {
    store.put(key, { kind: 'string', value: args[2], expiresAt: null });
    return Int(args[2].length);
  }
  const text = expectString(entry) + args[2];
  store.put(key, { kind: 'string', value: text, expiresAt: entry.expiresAt });
  return Int(text.length);
}

function strlen({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  return Int(expectString(entry).length);
}

function mget({ args, store }) {
  const out = [];
  for (const key of args.slice(1)) {
    const entry = store.get(key);
    out.push(entry && entry.kind === 'string' ? Bulk(entry.value) : NullV('bulk'));
  }
  return Arr(out);
}

function mset({ args, store }) {
  if ((args.length - 1) % 2 !== 0) throw wrongArgs('mset');
  for (let i = 1; i < args.length; i += 2) {
    store.put(args[i], { kind: 'string', value: args[i + 1], expiresAt: null });
  }
  return Simple('OK');
}

function setnx({ args, store }) {
  if (store.get(args[1])) return Int(0);
  store.put(args[1], { kind: 'string', value: args[2], expiresAt: null });
  return Int(1);
}

function expire({ args, store }) {
  const seconds = parseInt64(args[2]);
  if (seconds === null) throw new CommandError(NOT_INT);
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  if (seconds <= 0n) {
    store.del(args[1]);
    return Int(1);
  }
  entry.expiresAt = store.now() + Number(seconds) * 1000;
  store.touch(args[1]);
  return Int(1);
}

function ttl({ args, store }) {
  const ms = store.ttlMs(args[1]);
  if (ms === undefined) return Int(-2);
  if (ms === null) return Int(-1);
  return Int(Math.floor((ms + 500) / 1000));
}

function pttl({ args, store }) {
  const ms = store.ttlMs(args[1]);
  if (ms === undefined) return Int(-2);
  if (ms === null) return Int(-1);
  return Int(ms);
}

/* --------------------------------------------------------------- hashes */

function hset({ args, store }) {
  if ((args.length - 2) % 2 !== 0) throw wrongArgs('hset');
  const key = args[1];
  const entry = store.get(key);
  const map = entry ? expectHash(entry) : new Map();
  const expiresAt = entry ? entry.expiresAt : null;
  let added = 0;
  for (let i = 2; i < args.length; i += 2) {
    if (!map.has(args[i])) added += 1;
    map.set(args[i], args[i + 1]);
  }
  store.put(key, { kind: 'hash', value: map, expiresAt });
  return Int(added);
}

function hget({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return NullV('bulk');
  const map = expectHash(entry);
  return map.has(args[2]) ? Bulk(map.get(args[2])) : NullV('bulk');
}

function hdel({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  const map = expectHash(entry);
  let removed = 0;
  for (const field of args.slice(2)) {
    if (map.delete(field)) removed += 1;
  }
  if (removed > 0) store.touch(args[1]);
  if (map.size === 0) store.del(args[1]);
  return Int(removed);
}

function hgetall({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return MapV([]);
  const map = expectHash(entry);
  return MapV([...map.entries()].map(([f, v]) => [Bulk(f), Bulk(v)]));
}

function hkeys({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Arr([]);
  const map = expectHash(entry);
  return Arr([...map.keys()].map((f) => Bulk(f)));
}

function hincrby({ args, store }) {
  const key = args[1];
  const field = args[2];
  const delta = parseInt64(args[3]);
  if (delta === null) throw new CommandError(NOT_INT);
  const entry = store.get(key);
  const map = entry ? expectHash(entry) : new Map();
  const expiresAt = entry ? entry.expiresAt : null;
  let current = 0n;
  if (map.has(field)) {
    const parsed = parseInt64(map.get(field));
    if (parsed === null) throw new CommandError('ERR hash value is not an integer');
    current = parsed;
  }
  const next = current + delta;
  if (next < INT64_MIN || next > INT64_MAX) {
    throw new CommandError('ERR increment or decrement would overflow');
  }
  map.set(field, next.toString());
  store.put(key, { kind: 'hash', value: map, expiresAt });
  return Int(next);
}

/* ---------------------------------------------------------------- lists */

function pushBase({ args, store }, left) {
  const key = args[1];
  const entry = store.get(key);
  const list = entry ? expectList(entry) : [];
  const expiresAt = entry ? entry.expiresAt : null;
  for (const value of args.slice(2)) {
    if (left) list.unshift(value);
    else list.push(value);
  }
  store.put(key, { kind: 'list', value: list, expiresAt });
  return Int(list.length);
}

function lpush(ctx) { return pushBase(ctx, true); }
function rpush(ctx) { return pushBase(ctx, false); }

function popBase({ args, store }, left) {
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return NullV('bulk');
  const list = expectList(entry);
  const value = left ? list.shift() : list.pop();
  store.touch(key);
  if (list.length === 0) store.del(key);
  return Bulk(value);
}

function lpop(ctx) { return popBase(ctx, true); }
function rpop(ctx) { return popBase(ctx, false); }

function llen({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  return Int(expectList(entry).length);
}

function lrange({ args, store }) {
  const start = parseInt64(args[2]);
  const stop = parseInt64(args[3]);
  if (start === null || stop === null) throw new CommandError(NOT_INT);
  const entry = store.get(args[1]);
  if (!entry) return Arr([]);
  const list = expectList(entry);
  const len = list.length;
  let s = start < 0n ? len + Number(start) : Number(start);
  let e = stop < 0n ? len + Number(stop) : Number(stop);
  if (s < 0) s = 0;
  if (e >= len) e = len - 1;
  if (s > e || s >= len) return Arr([]);
  return Arr(list.slice(s, e + 1).map((v) => Bulk(v)));
}

async function blpopBase(ctx, left) {
  const { args, store, server, client } = ctx;
  const keys = args.slice(1, -1);
  const timeoutText = args[args.length - 1];
  if (/^-?(\d+)(\.\d+)?$/.test(timeoutText) === false) {
    throw new CommandError('ERR timeout is not a float or out of range');
  }
  const timeout = Number(timeoutText);
  if (!Number.isFinite(timeout)) throw new CommandError('ERR timeout is not a float or out of range');
  if (timeout < 0) throw new CommandError('ERR timeout is negative');

  for (const key of keys) {
    const entry = store.get(key);
    if (!entry) continue;
    const list = expectList(entry);
    if (list.length === 0) continue;
    const value = left ? list.shift() : list.pop();
    store.touch(key);
    if (list.length === 0) store.del(key);
    return Arr([Bulk(key), Bulk(value)]);
  }

  return server.block(keys, left ? 'left' : 'right', timeout * 1000, client);
}

function blpop(ctx) { return blpopBase(ctx, true); }
function brpop(ctx) { return blpopBase(ctx, false); }

/* ----------------------------------------------------------------- sets */

function sadd({ args, store }) {
  const key = args[1];
  const entry = store.get(key);
  const setMap = entry ? expectSet(entry) : new Map();
  const expiresAt = entry ? entry.expiresAt : null;
  let added = 0;
  for (const member of args.slice(2)) {
    if (!setMap.has(member)) {
      setMap.set(member, true);
      added += 1;
    }
  }
  store.put(key, { kind: 'set', value: setMap, expiresAt });
  return Int(added);
}

function srem({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  const setMap = expectSet(entry);
  let removed = 0;
  for (const member of args.slice(2)) if (setMap.delete(member)) removed += 1;
  if (removed > 0) store.touch(args[1]);
  if (setMap.size === 0) store.del(args[1]);
  return Int(removed);
}

function smembers({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return SetV([]);
  return SetV(setMembers(expectSet(entry)).map((m) => Bulk(m)));
}

function sismember({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  return Int(expectSet(entry).has(args[2]) ? 1 : 0);
}

function scard({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  return Int(expectSet(entry).size);
}

/* --------------------------------------------------------------- pubsub */

function subscribe({ args, server, client }) {
  const replies = [];
  for (const channel of args.slice(1)) {
    const count = server.subscribe(client, channel);
    replies.push(PushV([Bulk('subscribe'), Bulk(channel), Int(count)]));
  }
  return { __multi: replies };
}

function unsubscribe({ args, server, client }) {
  const channels = args.length > 1 ? args.slice(1) : [...client.channels];
  if (channels.length === 0) {
    return { __multi: [PushV([Bulk('unsubscribe'), NullV('bulk'), Int(0)])] };
  }
  const replies = [];
  for (const channel of channels) {
    const count = server.unsubscribe(client, channel);
    replies.push(PushV([Bulk('unsubscribe'), Bulk(channel), Int(count)]));
  }
  return { __multi: replies };
}

function psubscribe({ args, server, client }) {
  const replies = [];
  for (const pattern of args.slice(1)) {
    const count = server.psubscribe(client, pattern);
    replies.push(PushV([Bulk('psubscribe'), Bulk(pattern), Int(count)]));
  }
  return { __multi: replies };
}

function punsubscribe({ args, server, client }) {
  const pats = args.length > 1 ? args.slice(1) : [...client.patterns];
  if (pats.length === 0) {
    return { __multi: [PushV([Bulk('punsubscribe'), NullV('bulk'), Int(client.channels.size)])] };
  }
  const replies = [];
  for (const pattern of pats) {
    const count = server.punsubscribe(client, pattern);
    replies.push(PushV([Bulk('punsubscribe'), Bulk(pattern), Int(count)]));
  }
  return { __multi: replies };
}

function publish({ args, server }) {
  return Int(server.publish(args[1], args[2]));
}

/* -------------------------------------------------------------- floats */

function parseFloatStrict(text) {
  const t = String(text).trim();
  if (/^[+-]?(inf|infinity)$/i.test(t)) return t.startsWith('-') ? -Infinity : Infinity;
  if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(t) === false) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Format like Redis' INCRBYFLOAT: plain decimal, trailing zeros trimmed. */
function formatFloat(n) {
  if (Math.abs(n) < 1e-4) {
    return n.toFixed(17).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  }
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return String(n);
  return String(parseFloat(n.toPrecision(15)));
}

function incrbyfloat({ args, store }) {
  const key = args[1];
  const delta = parseFloatStrict(args[2]);
  if (delta === null) throw new CommandError('ERR value is not a valid float');
  const entry = store.get(key);
  let current = 0;
  let expiresAt = null;
  if (entry) {
    const text = expectString(entry);
    const parsed = parseFloatStrict(text);
    if (parsed === null) throw new CommandError('ERR value is not a valid float');
    current = parsed;
    expiresAt = entry.expiresAt;
  }
  const next = current + delta;
  if (!Number.isFinite(next)) throw new CommandError('ERR increment would produce NaN or Infinity');
  const out = formatFloat(next);
  store.put(key, { kind: 'string', value: out, expiresAt });
  return Bulk(out);
}

/* ---------------------------------------------------------------- scan */

function scan({ args, store }) {
  if (/^\d+$/.test(args[1]) === false) throw new CommandError('ERR invalid cursor');
  const cursor = BigInt(args[1]);
  let pattern = '*';
  let count = 10;
  let type = null;
  for (let i = 2; i < args.length; i += 2) {
    const opt = args[i].toUpperCase();
    if (i + 1 >= args.length) throw new CommandError(SYNTAX);
    if (opt === 'MATCH') pattern = args[i + 1];
    else if (opt === 'COUNT') {
      const n = parseInt64(args[i + 1]);
      if (n === null) throw new CommandError(NOT_INT);
      if (n <= 0n) throw new CommandError(SYNTAX);
      count = Number(n);
    } else if (opt === 'TYPE') type = args[i + 1];
    else throw new CommandError(SYNTAX);
  }

  const keys = store.keys().filter((key) => {
    if (!globMatch(pattern, key)) return false;
    if (type !== null) {
      const entry = store.get(key);
      if (!entry || entry.kind !== type) return false;
    }
    return true;
  });

  const index = cursor > BigInt(keys.length) ? keys.length : Number(cursor);
  const batch = keys.slice(index, index + count);
  const next = index + count >= keys.length ? '0' : String(index + count);
  return Arr([Bulk(next), Arr(batch.map((key) => Bulk(key)))]);
}

/* ---------------------------------------------------------- transactions */

function multi({ client }) {
  if (client.multi) throw new CommandError('ERR MULTI calls can not be nested');
  client.multi = { queue: [], dirty: false };
  return Simple('OK');
}

async function exec({ client, store, execute }) {
  if (!client.multi) throw new CommandError('ERR EXEC without MULTI');
  const tx = client.multi;
  client.multi = null;
  const watched = [...client.watched.entries()];
  client.watched.clear();
  const casDirty = watched.some(([key, version]) => store.version(key) !== version);
  if (tx.dirty) throw new CommandError('EXECABORT Transaction discarded because of previous errors.');
  if (casDirty) return NullV('array');
  const replies = [];
  for (const queued of tx.queue) replies.push(await execute(client, queued));
  return Arr(replies);
}

function discard({ client }) {
  if (!client.multi) throw new CommandError('ERR DISCARD without MULTI');
  client.multi = null;
  client.watched.clear();
  return Simple('OK');
}

function watch({ args, client, store }) {
  if (client.multi) throw new CommandError('ERR WATCH inside MULTI is not allowed');
  for (const key of args.slice(1)) client.watched.set(key, store.version(key));
  return Simple('OK');
}

function unwatch({ client }) {
  client.watched.clear();
  return Simple('OK');
}

/* -------------------------------------------------------- HSCAN / SSCAN */

function parseCursor(text) {
  if (/^\d+$/.test(text) === false) throw new CommandError('ERR invalid cursor');
  return BigInt(text);
}

function parseCursorOptions(args, start, { allowNoValues = false } = {}) {
  let pattern = '*';
  let count = 10;
  let noValues = false;
  let i = start;
  while (i < args.length) {
    const opt = args[i].toUpperCase();
    if (opt === 'MATCH' || opt === 'COUNT') {
      if (i + 1 >= args.length) throw new CommandError(SYNTAX);
      if (opt === 'MATCH') pattern = args[i + 1];
      else {
        const n = parseInt64(args[i + 1]);
        if (n === null) throw new CommandError(NOT_INT);
        if (n <= 0n) throw new CommandError(SYNTAX);
        count = Number(n);
      }
      i += 2;
    } else if (allowNoValues && opt === 'NOVALUES') {
      noValues = true;
      i += 1;
    } else {
      throw new CommandError(SYNTAX);
    }
  }
  return { pattern, count, noValues };
}

function hscan({ args, store }) {
  const cursor = parseCursor(args[2]);
  const { pattern, count, noValues } = parseCursorOptions(args, 3, { allowNoValues: true });
  const entry = store.get(args[1]);
  if (!entry) return Arr([Bulk('0'), Arr([])]);
  const map = expectHash(entry);
  const fields = [...map.keys()].filter((field) => globMatch(pattern, field));
  // Small hashes are listpack-encoded in Redis, which returns everything in one call.
  const effective = map.size <= 128 ? fields.length : count;
  const index = cursor > BigInt(fields.length) ? fields.length : Number(cursor);
  const batch = fields.slice(index, index + effective);
  const next = index + effective >= fields.length ? '0' : String(index + effective);
  const flat = [];
  for (const field of batch) {
    flat.push(Bulk(field));
    if (!noValues) flat.push(Bulk(map.get(field)));
  }
  return Arr([Bulk(next), Arr(flat)]);
}

function sscan({ args, store }) {
  const cursor = parseCursor(args[2]);
  const { pattern, count } = parseCursorOptions(args, 3);
  const entry = store.get(args[1]);
  if (!entry) return Arr([Bulk('0'), Arr([])]);
  const setMap = expectSet(entry);
  const members = setMembers(setMap).filter((member) => globMatch(pattern, member));
  const allInts = [...setMap.keys()].every((member) => parseInt64(member) !== null);
  // intset (<=512) and listpack (<=128) sets return everything in one call.
  const effective = setMap.size <= (allInts ? 512 : 128) ? members.length : count;
  const index = cursor > BigInt(members.length) ? members.length : Number(cursor);
  const batch = members.slice(index, index + effective);
  const next = index + effective >= members.length ? '0' : String(index + effective);
  return Arr([Bulk(next), Arr(batch.map((member) => Bulk(member)))]);
}

/* --------------------------------------------------------------- server */

const SERVER_VERSION = '8.12.2';

function hello({ args, client }) {
  let proto = client.protocol;
  if (args.length > 1) {
    const requested = parseInt64(args[1]);
    if (requested === 2n) proto = 2;
    else if (requested === 3n) proto = 3;
    else throw new CommandError('NOPROTO unsupported protocol version');
  }
  client.protocol = proto;
  return MapV([
    [Bulk('server'), Bulk('redis')],
    [Bulk('version'), Bulk(SERVER_VERSION)],
    [Bulk('proto'), Int(proto)],
    [Bulk('id'), Int(client.id)],
    [Bulk('mode'), Bulk('standalone')],
    [Bulk('role'), Bulk('master')],
    [Bulk('modules'), Arr([])],
  ]);
}

function clientCmd({ args, client }) {
  const sub = args[1].toUpperCase();
  if (sub === 'SETINFO') return Simple('OK');
  if (sub === 'SETNAME') return Simple('OK');
  if (sub === 'GETNAME') return NullV('bulk');
  if (sub === 'ID') return Int(client.id);
  throw new CommandError(
    `ERR Unknown subcommand or wrong number of arguments for '${args[1]}'. Try CLIENT HELP.`,
  );
}

function select({ args }) {
  if (parseInt64(args[1]) === null) throw new CommandError(NOT_INT);
  return Simple('OK');
}

function flushall({ store }) {
  store.clear();
  return Simple('OK');
}

function command({ args, protocol }) {
  // Enough surface for clients that probe COMMAND on connect.
  if (args.length > 1 && args[1].toUpperCase() === 'DOCS') return MapV([]);
  if (args.length > 1 && args[1].toUpperCase() === 'COUNT') return Int(Object.keys(table).length);
  return Arr([]);
}

function info() {
  return Bulk('# Server\r\nredis_version:8.12.2\r\nredis_mode:standalone\r\n');
}

/* ---------------------------------------------------------------- table */

// arity: positive = exact number of args including the command name,
// negative = minimum number of args including the command name.
export const table = {
  ping: { arity: -1, fn: ping },
  echo: { arity: 2, fn: echo },
  quit: { arity: 1, fn: () => Simple('OK') },
  set: { arity: -3, fn: set },
  get: { arity: 2, fn: get },
  del: { arity: -2, fn: del },
  exists: { arity: -2, fn: exists },
  type: { arity: 2, fn: type },
  incr: { arity: 2, fn: incr },
  decr: { arity: 2, fn: decr },
  incrby: { arity: 3, fn: incrby },
  decrby: { arity: 3, fn: decrby },
  append: { arity: 3, fn: append },
  strlen: { arity: 2, fn: strlen },
  mget: { arity: -2, fn: mget },
  mset: { arity: -3, fn: mset },
  setnx: { arity: 3, fn: setnx },
  expire: { arity: 3, fn: expire },
  ttl: { arity: 2, fn: ttl },
  pttl: { arity: 2, fn: pttl },
  hset: { arity: -4, fn: hset },
  hget: { arity: 3, fn: hget },
  hdel: { arity: -3, fn: hdel },
  hgetall: { arity: 2, fn: hgetall },
  hkeys: { arity: 2, fn: hkeys },
  hincrby: { arity: 4, fn: hincrby },
  lpush: { arity: -3, fn: lpush },
  rpush: { arity: -3, fn: rpush },
  lpop: { arity: 2, fn: lpop },
  rpop: { arity: 2, fn: rpop },
  llen: { arity: 2, fn: llen },
  lrange: { arity: 4, fn: lrange },
  blpop: { arity: -3, fn: blpop },
  brpop: { arity: -3, fn: brpop },
  sadd: { arity: -3, fn: sadd },
  srem: { arity: -3, fn: srem },
  smembers: { arity: 2, fn: smembers },
  sismember: { arity: 3, fn: sismember },
  scard: { arity: 2, fn: scard },
  incrbyfloat: { arity: 3, fn: incrbyfloat },
  scan: { arity: -2, fn: scan },
  multi: { arity: 1, fn: multi },
  exec: { arity: 1, fn: exec },
  discard: { arity: 1, fn: discard },
  watch: { arity: -2, fn: watch },
  unwatch: { arity: 1, fn: unwatch },
  hscan: { arity: -3, fn: hscan },
  sscan: { arity: -3, fn: sscan },
  subscribe: { arity: -2, fn: subscribe },
  unsubscribe: { arity: -1, fn: unsubscribe },
  psubscribe: { arity: -2, fn: psubscribe },
  punsubscribe: { arity: -1, fn: punsubscribe },
  publish: { arity: 3, fn: publish },
  hello: { arity: -1, fn: hello },
  client: { arity: -2, fn: clientCmd },
  select: { arity: 2, fn: select },
  flushall: { arity: -1, fn: flushall },
  command: { arity: -1, fn: command },
  info: { arity: -1, fn: info },
};

export { Err };
