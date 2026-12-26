// Command table. Every handler receives a context:
//   { args, client, server, protocol, store }
// and returns a reply value understood by resp.encode (or { __multi: [...] }
// when one command produces several replies, e.g. SUBSCRIBE).

import {
  Simple, Err, Bulk, Int, NullV, Arr, MapV, SetV, PushV, DoubleV,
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

/* ------------------------------------------------------ string extras */

function getdel({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return NullV('bulk');
  const value = expectString(entry);
  store.del(args[1]);
  return Bulk(value);
}

function getex({ args, store }) {
  let mode = null;
  let amount = 0n;
  let i = 2;
  while (i < args.length) {
    const opt = args[i].toUpperCase();
    if (opt === 'PERSIST') {
      if (mode || i + 1 !== args.length) throw new CommandError(SYNTAX);
      mode = 'PERSIST';
      i += 1;
    } else if (opt === 'EX' || opt === 'PX' || opt === 'EXAT' || opt === 'PXAT') {
      if (mode || i + 1 >= args.length) throw new CommandError(SYNTAX);
      const n = parseInt64(args[i + 1]);
      if (n === null) throw new CommandError(NOT_INT);
      if ((opt === 'EX' || opt === 'PX') && n <= 0n) {
        throw new CommandError("ERR invalid expire time in 'getex' command");
      }
      mode = opt;
      amount = n;
      i += 2;
    } else {
      throw new CommandError(SYNTAX);
    }
  }
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return NullV('bulk');
  const value = expectString(entry);
  if (mode === 'PERSIST') {
    if (entry.expiresAt !== null) {
      entry.expiresAt = null;
      store.touch(key);
    }
  } else if (mode === 'EX' || mode === 'PX') {
    const ms = mode === 'EX' ? Number(amount) * 1000 : Number(amount);
    entry.expiresAt = store.now() + ms;
    store.touch(key);
  } else if (mode === 'EXAT' || mode === 'PXAT') {
    const ms = mode === 'EXAT' ? Number(amount) * 1000 : Number(amount);
    if (ms <= store.now()) store.del(key);
    else {
      entry.expiresAt = ms;
      store.touch(key);
    }
  }
  return Bulk(value);
}

function setrange({ args, store }) {
  const offset = parseInt64(args[2]);
  if (offset === null) throw new CommandError(NOT_INT);
  if (offset < 0n) throw new CommandError('ERR offset is out of range');
  const key = args[1];
  const value = args[3];
  const entry = store.get(key);
  const current = entry ? expectString(entry) : '';
  if (value === '') return Int(Buffer.from(current, 'utf8').length);
  const bytes = Buffer.from(current, 'utf8');
  const vbytes = Buffer.from(value, 'utf8');
  const off = Number(offset);
  const buf = Buffer.alloc(Math.max(bytes.length, off + vbytes.length));
  bytes.copy(buf, 0);
  vbytes.copy(buf, off);
  store.put(key, { kind: 'string', value: buf.toString('utf8'), expiresAt: entry ? entry.expiresAt : null });
  return Int(buf.length);
}

function getrange({ args, store }) {
  const start = parseInt64(args[2]);
  const end = parseInt64(args[3]);
  if (start === null || end === null) throw new CommandError(NOT_INT);
  const entry = store.get(args[1]);
  if (!entry) return Bulk('');
  const buf = Buffer.from(expectString(entry), 'utf8');
  const len = buf.length;
  let s = start < 0n ? len + Number(start) : Number(start);
  let e = end < 0n ? len + Number(end) : Number(end);
  if (s < 0) s = 0;
  if (e >= len) e = len - 1;
  if (s > e || s >= len) return Bulk('');
  return Bulk(buf.subarray(s, e + 1).toString('utf8'));
}

function msetnx({ args, store }) {
  if ((args.length - 1) % 2 !== 0) throw wrongArgs('msetnx');
  for (let i = 1; i < args.length; i += 2) if (store.get(args[i])) return Int(0);
  for (let i = 1; i < args.length; i += 2) {
    store.put(args[i], { kind: 'string', value: args[i + 1], expiresAt: null });
  }
  return Int(1);
}

/* -------------------------------------------------------- list extras */

function ltrim({ args, store }) {
  const start = parseInt64(args[2]);
  const stop = parseInt64(args[3]);
  if (start === null || stop === null) throw new CommandError(NOT_INT);
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return Simple('OK');
  const list = expectList(entry);
  const len = list.length;
  let s = start < 0n ? len + Number(start) : Number(start);
  let e = stop < 0n ? len + Number(stop) : Number(stop);
  if (s < 0) s = 0;
  if (e >= len) e = len - 1;
  const kept = s > e || s >= len ? [] : list.slice(s, e + 1);
  if (kept.length === 0) store.del(key);
  else store.put(key, { kind: 'list', value: kept, expiresAt: entry.expiresAt });
  return Simple('OK');
}

function linsert({ args, store }) {
  const where = args[2].toUpperCase();
  if (where !== 'BEFORE' && where !== 'AFTER') throw new CommandError(SYNTAX);
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return Int(0);
  const list = expectList(entry);
  const pivot = list.indexOf(args[3]);
  if (pivot === -1) return Int(-1);
  list.splice(where === 'BEFORE' ? pivot : pivot + 1, 0, args[4]);
  store.touch(key);
  return Int(list.length);
}

function lpos({ args, store }) {
  let rank = 1n;
  let count = null;
  let maxlen = 0n;
  let wantCount = false;
  let i = 3;
  while (i < args.length) {
    if (i + 1 >= args.length) throw new CommandError(SYNTAX);
    const opt = args[i].toUpperCase();
    if (opt !== 'RANK' && opt !== 'COUNT' && opt !== 'MAXLEN') throw new CommandError(SYNTAX);
    const n = parseInt64(args[i + 1]);
    if (n === null) throw new CommandError(NOT_INT);
    if (opt === 'RANK') {
      if (n === 0n) {
        throw new CommandError("ERR RANK can't be zero: use 1 to start from the first match, 2 from the second ... or use negative to start from the end of the list");
      }
      rank = n;
    } else if (opt === 'COUNT') {
      if (n < 0n) throw new CommandError("ERR COUNT can't be negative");
      count = n;
      wantCount = true;
    } else {
      if (n < 0n) throw new CommandError("ERR MAXLEN can't be negative");
      maxlen = n;
    }
    i += 2;
  }
  const entry = store.get(args[1]);
  if (!entry) return wantCount ? Arr([]) : NullV('bulk');
  const list = expectList(entry);
  const element = args[2];
  const scan = maxlen > 0n ? Math.min(list.length, Number(maxlen)) : list.length;
  const found = [];
  if (rank > 0n) {
    for (let idx = 0; idx < scan; idx += 1) if (list[idx] === element) found.push(idx);
  } else {
    for (let step = 0; step < scan; step += 1) {
      const idx = list.length - 1 - step;
      if (list[idx] === element) found.push(idx);
    }
  }
  const skip = Math.abs(Number(rank)) - 1;
  const ordered = found.slice(skip);
  if (!wantCount) return ordered.length === 0 ? NullV('bulk') : Int(ordered[0]);
  const picked = count === 0n ? ordered : ordered.slice(0, Number(count));
  return Arr(picked.map((idx) => Int(idx)));
}

function lmoveCore(ctx, src, dst, from, to) {
  const { store } = ctx;
  const srcEntry = store.get(src);
  if (srcEntry) expectList(srcEntry);
  const dstEntry = store.get(dst);
  if (dstEntry) expectList(dstEntry);
  if (!srcEntry) return NullV('bulk');
  const srcList = srcEntry.value;
  if (srcList.length === 0) return NullV('bulk');
  const value = from === 'LEFT' ? srcList.shift() : srcList.pop();
  if (srcList.length === 0) store.del(src);
  else store.touch(src);
  const dstNow = store.get(dst);
  if (dstNow) {
    if (to === 'LEFT') dstNow.value.unshift(value);
    else dstNow.value.push(value);
    store.touch(dst);
  } else {
    store.put(dst, { kind: 'list', value: [value], expiresAt: null });
  }
  return Bulk(value);
}

function lmove(ctx) {
  const { args, store } = ctx;
  const from = args[3].toUpperCase();
  const to = args[4].toUpperCase();
  if ((from !== 'LEFT' && from !== 'RIGHT') || (to !== 'LEFT' && to !== 'RIGHT')) {
    throw new CommandError(SYNTAX);
  }
  return lmoveCore({ store }, args[1], args[2], from, to);
}

function rpoplpush(ctx) {
  return lmoveCore(ctx, ctx.args[1], ctx.args[2], 'RIGHT', 'LEFT');
}

/* --------------------------------------------------- set algebra/extras */

function orderMemberList(members) {
  const allInts = members.every((m) => parseInt64(m) !== null);
  if (allInts) {
    return [...members].sort((a, b) => {
      const x = BigInt(a);
      const y = BigInt(b);
      return x < y ? -1 : x > y ? 1 : 0;
    });
  }
  return members;
}

function gatherSets(args, start, store) {
  const sets = [];
  for (let i = start; i < args.length; i += 1) {
    const entry = store.get(args[i]);
    sets.push(entry ? expectSet(entry) : null);
  }
  return sets;
}

function setOpMembers(sets, op) {
  if (op === 'inter') {
    if (sets.some((s) => s === null)) return [];
    return [...sets[0].keys()].filter((member) => sets.every((s) => s.has(member)));
  }
  if (op === 'union') {
    const out = [];
    const seen = new Set();
    for (const s of sets) {
      if (!s) continue;
      for (const member of s.keys()) {
        if (!seen.has(member)) {
          seen.add(member);
          out.push(member);
        }
      }
    }
    return out;
  }
  // diff
  if (sets[0] === null) return [];
  return [...sets[0].keys()].filter((member) => !sets.slice(1).some((s) => s && s.has(member)));
}

function setOpReply(ctx, op) {
  const members = setOpMembers(gatherSets(ctx.args, 1, ctx.store), op);
  return SetV(orderMemberList(members).map((m) => Bulk(m)));
}

function setOpStore(ctx, op, storeName) {
  const { args, store } = ctx;
  const dest = args[1];
  const members = setOpMembers(gatherSets(args, 2, store), op);
  if (members.length === 0) {
    store.del(dest);
    return Int(0);
  }
  const map = new Map();
  for (const member of orderMemberList(members)) map.set(member, true);
  store.put(dest, { kind: 'set', value: map, expiresAt: null });
  return Int(members.length);
}

function sinter(ctx) { return setOpReply(ctx, 'inter'); }
function sunion(ctx) { return setOpReply(ctx, 'union'); }
function sdiff(ctx) { return setOpReply(ctx, 'diff'); }
function sinterstore(ctx) { return setOpStore(ctx, 'inter', 'sinterstore'); }
function sunionstore(ctx) { return setOpStore(ctx, 'union', 'sunionstore'); }
function sdiffstore(ctx) { return setOpStore(ctx, 'diff', 'sdiffstore'); }

function smove({ args, store }) {
  const src = args[1];
  const dst = args[2];
  const member = args[3];
  const srcEntry = store.get(src);
  if (srcEntry) expectSet(srcEntry);
  const dstEntry = store.get(dst);
  if (dstEntry) expectSet(dstEntry);
  if (!srcEntry) return Int(0);
  const srcSet = srcEntry.value;
  if (!srcSet.has(member)) return Int(0);
  if (src === dst) return Int(1);
  srcSet.delete(member);
  if (srcSet.size === 0) store.del(src);
  else store.touch(src);
  const dstMap = dstEntry ? dstEntry.value : new Map();
  dstMap.set(member, true);
  store.put(dst, { kind: 'set', value: dstMap, expiresAt: dstEntry ? dstEntry.expiresAt : null });
  return Int(1);
}

function shuffleCopy(list) {
  const pool = [...list];
  for (let i = 0; i < pool.length; i += 1) {
    const j = i + Math.floor(Math.random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

function spop({ args, store }) {
  if (args.length > 3) throw new CommandError(SYNTAX);
  let count = null;
  if (args.length === 3) {
    if (/^\d+$/.test(args[2]) === false) throw new CommandError('ERR value is out of range, must be positive');
    const n = parseInt64(args[2]);
    if (n === null) throw new CommandError('ERR value is out of range, must be positive');
    count = Number(n);
  }
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return count === null ? NullV('bulk') : SetV([]);
  const map = expectSet(entry);
  const members = orderMemberList([...map.keys()]);
  if (count === null) {
    const member = members[Math.floor(Math.random() * members.length)];
    map.delete(member);
    if (map.size === 0) store.del(key);
    else store.touch(key);
    return Bulk(member);
  }
  if (count === 0) return SetV([]);
  const picked = shuffleCopy(members).slice(0, Math.min(count, members.length));
  for (const member of picked) map.delete(member);
  if (map.size === 0) store.del(key);
  else store.touch(key);
  return SetV(picked.map((m) => Bulk(m)));
}

function srandmember({ args, store }) {
  if (args.length > 3) throw new CommandError(SYNTAX);
  let count = null;
  if (args.length === 3) {
    if (/^(0|-?[1-9][0-9]*)$/.test(args[2]) === false) throw new CommandError(NOT_INT);
    const n = parseInt64(args[2]);
    if (n === null) throw new CommandError(NOT_INT);
    count = Number(n);
  }
  const entry = store.get(args[1]);
  if (!entry) return count === null ? NullV('bulk') : Arr([]);
  const map = expectSet(entry);
  const all = orderMemberList([...map.keys()]);
  if (count === null) return Bulk(all[Math.floor(Math.random() * all.length)]);
  if (count === 0) return Arr([]);
  let picked;
  if (count > 0) {
    picked = count >= all.length ? all : shuffleCopy(all).slice(0, count);
  } else {
    picked = [];
    for (let i = 0; i < -count; i += 1) picked.push(all[Math.floor(Math.random() * all.length)]);
  }
  return Arr(picked.map((m) => Bulk(m)));
}

/* ------------------------------------------------------- expiry extras */

function persist({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry || entry.expiresAt === null) return Int(0);
  entry.expiresAt = null;
  store.touch(args[1]);
  return Int(1);
}

function expireAtBase(ctx, ms) {
  const { args, store } = ctx;
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return Int(0);
  if (ms <= store.now()) store.del(key);
  else {
    entry.expiresAt = ms;
    store.touch(key);
  }
  return Int(1);
}

function expireat({ args, store }) {
  const ts = parseInt64(args[2]);
  if (ts === null) throw new CommandError(NOT_INT);
  return expireAtBase({ args, store }, Number(ts) * 1000);
}

function pexpire({ args, store }) {
  const ms = parseInt64(args[2]);
  if (ms === null) throw new CommandError(NOT_INT);
  return expireAtBase({ args, store }, store.now() + Number(ms));
}

function expiretime({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Int(-2);
  if (entry.expiresAt === null) return Int(-1);
  return Int(Math.ceil(entry.expiresAt / 1000));
}

function pexpiretime({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Int(-2);
  if (entry.expiresAt === null) return Int(-1);
  return Int(entry.expiresAt);
}

/* ---------------------------------------------------------- sorted sets */

function expectZset(entry) {
  if (entry.kind !== 'zset') throw new CommandError(WRONGTYPE);
  return entry.value;
}

/** Redis prints scores with shortest round-trip digits, scientific only for
 *  |x| >= 1e20 or |x| < 1e-6 (thresholds checked against redis-server 8.12.2). */
export function formatScore(n) {
  if (Number.isNaN(n)) return 'nan';
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e20 || abs < 1e-6) return n.toExponential();
  return String(n);
}

function scoreReply(n, protocol) {
  return protocol >= 3 ? DoubleV(n) : Bulk(formatScore(n));
}

function compareBytes(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Entries ordered by score ascending, then member bytewise (ties). */
function sortedEntries(map) {
  return [...map.entries()].sort((a, b) => {
    if (a[1] < b[1]) return -1;
    if (a[1] > b[1]) return 1;
    return compareBytes(a[0], b[0]);
  });
}

function parseScoreBound(text) {
  const exclusive = text.startsWith('(');
  const value = parseFloatStrict(exclusive ? text.slice(1) : text);
  if (value === null) return null;
  return { value, exclusive };
}

function parseLexBound(text) {
  if (text === '-') return { kind: 'neg' };
  if (text === '+') return { kind: 'pos' };
  if (text.startsWith('[')) return { kind: 'inc', value: text.slice(1) };
  if (text.startsWith('(')) return { kind: 'exc', value: text.slice(1) };
  return null;
}

function lexMinOk(member, bound) {
  if (bound.kind === 'neg') return true;
  if (bound.kind === 'pos') return false;
  const c = compareBytes(member, bound.value);
  return bound.kind === 'inc' ? c >= 0 : c > 0;
}

function lexMaxOk(member, bound) {
  if (bound.kind === 'pos') return true;
  if (bound.kind === 'neg') return false;
  const c = compareBytes(member, bound.value);
  return bound.kind === 'inc' ? c <= 0 : c < 0;
}

function zadd(ctx) {
  const { args, store, protocol } = ctx;
  let nx = false;
  let xx = false;
  let gt = false;
  let lt = false;
  let ch = false;
  let incr = false;
  let i = 2;
  while (i < args.length) {
    const opt = args[i].toUpperCase();
    if (opt === 'NX') nx = true;
    else if (opt === 'XX') xx = true;
    else if (opt === 'GT') gt = true;
    else if (opt === 'LT') lt = true;
    else if (opt === 'CH') ch = true;
    else if (opt === 'INCR') incr = true;
    else break;
    i += 1;
  }
  if (nx && xx) throw new CommandError('ERR XX and NX options at the same time are not compatible');
  if ((gt && lt) || (nx && (gt || lt))) {
    throw new CommandError('ERR GT, LT, and/or NX options at the same time are not compatible');
  }
  const rest = args.length - i;
  if (rest < 2 || rest % 2 !== 0) throw new CommandError(SYNTAX);
  if (incr && rest !== 2) throw new CommandError('ERR INCR option supports a single increment-element pair');

  const pairs = [];
  for (let j = i; j < args.length; j += 2) {
    const score = parseFloatStrict(args[j]);
    if (score === null) throw new CommandError('ERR value is not a valid float');
    pairs.push([score, args[j + 1]]);
  }

  const key = args[1];
  const entry = store.get(key);
  const map = entry ? expectZset(entry) : new Map();
  const expiresAt = entry ? entry.expiresAt : null;

  if (incr) {
    const [delta, member] = pairs[0];
    const existing = map.get(member);
    const target = (existing ?? 0) + delta;
    if (Number.isNaN(target)) throw new CommandError('ERR resulting score is not a number (NaN)');
    let ok = true;
    if (existing !== undefined) {
      if (nx) ok = false;
      else if (gt && !(target > existing)) ok = false;
      else if (lt && !(target < existing)) ok = false;
    } else if (xx) {
      ok = false;
    }
    if (!ok) return NullV('bulk');
    map.set(member, target);
    store.put(key, { kind: 'zset', value: map, expiresAt });
    return scoreReply(target, protocol);
  }

  let added = 0;
  let changed = 0;
  for (const [score, member] of pairs) {
    const existing = map.get(member);
    if (existing === undefined) {
      if (xx) continue;
      map.set(member, score);
      added += 1;
    } else {
      if (nx) continue;
      if (gt && !(score > existing)) continue;
      if (lt && !(score < existing)) continue;
      if (score !== existing) {
        map.set(member, score);
        changed += 1;
      }
    }
  }
  if (added > 0 || changed > 0) store.put(key, { kind: 'zset', value: map, expiresAt });
  return Int(ch ? added + changed : added);
}

function zscore({ args, store, protocol }) {
  const entry = store.get(args[1]);
  if (!entry) return NullV('bulk');
  const map = expectZset(entry);
  if (!map.has(args[2])) return NullV('bulk');
  return scoreReply(map.get(args[2]), protocol);
}

function zcard({ args, store }) {
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  return Int(expectZset(entry).size);
}

function zcount({ args, store }) {
  const min = parseScoreBound(args[2]);
  const max = parseScoreBound(args[3]);
  if (min === null || max === null) throw new CommandError('ERR min or max is not a float');
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  const map = expectZset(entry);
  let n = 0;
  for (const score of map.values()) {
    const low = min.exclusive ? score > min.value : score >= min.value;
    const high = max.exclusive ? score < max.value : score <= max.value;
    if (low && high) n += 1;
  }
  return Int(n);
}

function zrankBase(ctx, reverse) {
  const { args, store, protocol } = ctx;
  const name = args[0].toLowerCase();
  if (args.length > 4) throw new CommandError(`ERR wrong number of arguments for '${name}' command`);
  let withScore = false;
  if (args.length === 4) {
    if (args[3].toUpperCase() !== 'WITHSCORE') throw new CommandError(SYNTAX);
    withScore = true;
  }
  const entry = store.get(args[1]);
  if (!entry) return withScore ? NullV('array') : NullV('bulk');
  const map = expectZset(entry);
  if (!map.has(args[2])) return withScore ? NullV('array') : NullV('bulk');
  const entries = sortedEntries(map);
  let index = entries.findIndex(([member]) => member === args[2]);
  if (reverse) index = entries.length - 1 - index;
  if (!withScore) return Int(index);
  return Arr([Int(index), scoreReply(map.get(args[2]), protocol)]);
}

function zrank(ctx) { return zrankBase(ctx, false); }
function zrevrank(ctx) { return zrankBase(ctx, true); }

function zrem({ args, store }) {
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return Int(0);
  const map = expectZset(entry);
  let removed = 0;
  for (const member of args.slice(2)) {
    if (map.delete(member)) removed += 1;
  }
  if (removed > 0) {
    if (map.size === 0) store.del(key);
    else store.touch(key);
  }
  return Int(removed);
}

function zincrby({ args, store, protocol }) {
  const delta = parseFloatStrict(args[2]);
  if (delta === null) throw new CommandError('ERR value is not a valid float');
  const key = args[1];
  const member = args[3];
  const entry = store.get(key);
  const map = entry ? expectZset(entry) : new Map();
  const existing = map.get(member);
  const target = (existing ?? 0) + delta;
  if (Number.isNaN(target)) throw new CommandError('ERR resulting score is not a number (NaN)');
  map.set(member, target);
  store.put(key, { kind: 'zset', value: map, expiresAt: entry ? entry.expiresAt : null });
  return scoreReply(target, protocol);
}

function zrange({ args, store, protocol }) {
  const key = args[1];
  let withScores = false;
  let rev = false;
  let byScore = false;
  let byLex = false;
  let limit = null;
  let i = 4;
  while (i < args.length) {
    const opt = args[i].toUpperCase();
    if (opt === 'WITHSCORES') {
      withScores = true;
      i += 1;
    } else if (opt === 'REV') {
      rev = true;
      i += 1;
    } else if (opt === 'BYSCORE') {
      byScore = true;
      i += 1;
    } else if (opt === 'BYLEX') {
      byLex = true;
      i += 1;
    } else if (opt === 'LIMIT') {
      if (i + 2 >= args.length) throw new CommandError(SYNTAX);
      const offset = parseInt64(args[i + 1]);
      const count = parseInt64(args[i + 2]);
      if (offset === null || count === null) throw new CommandError(NOT_INT);
      limit = { offset: Number(offset), count: Number(count) };
      i += 3;
    } else {
      throw new CommandError(SYNTAX);
    }
  }
  if (byScore && byLex) throw new CommandError(SYNTAX);
  if (limit && !byScore && !byLex) {
    throw new CommandError('ERR syntax error, LIMIT is only supported in combination with either BYSCORE or BYLEX');
  }

  let start = 0n;
  let stop = 0n;
  let scoreMin = null;
  let scoreMax = null;
  let lexMin = null;
  let lexMax = null;
  if (byScore) {
    const minText = rev ? args[3] : args[2];
    const maxText = rev ? args[2] : args[3];
    scoreMin = parseScoreBound(minText);
    scoreMax = parseScoreBound(maxText);
    if (scoreMin === null || scoreMax === null) throw new CommandError('ERR min or max is not a float');
  } else if (byLex) {
    const minText = rev ? args[3] : args[2];
    const maxText = rev ? args[2] : args[3];
    lexMin = parseLexBound(minText);
    lexMax = parseLexBound(maxText);
    if (lexMin === null || lexMax === null) throw new CommandError('ERR min or max not valid string range item');
  } else {
    start = parseInt64(args[2]);
    stop = parseInt64(args[3]);
    if (start === null || stop === null) throw new CommandError(NOT_INT);
  }

  const entry = store.get(key);
  if (!entry) return Arr([]);
  const map = expectZset(entry);
  let entries = sortedEntries(map);

  let selected;
  if (byScore) {
    selected = entries.filter(([, score]) => {
      const low = scoreMin.exclusive ? score > scoreMin.value : score >= scoreMin.value;
      const high = scoreMax.exclusive ? score < scoreMax.value : score <= scoreMax.value;
      return low && high;
    });
    if (rev) selected = [...selected].reverse();
  } else if (byLex) {
    selected = entries.filter(([member]) => lexMinOk(member, lexMin) && lexMaxOk(member, lexMax));
    if (rev) selected = [...selected].reverse();
  } else {
    entries = rev ? [...entries].reverse() : entries;
    const len = entries.length;
    let s = start < 0n ? len + Number(start) : Number(start);
    let e = stop < 0n ? len + Number(stop) : Number(stop);
    if (s < 0) s = 0;
    if (e >= len) e = len - 1;
    selected = s > e || s >= len ? [] : entries.slice(s, e + 1);
  }

  if (limit) {
    const offset = Math.max(0, limit.offset);
    selected = limit.count < 0
      ? selected.slice(offset)
      : selected.slice(offset, offset + limit.count);
  }

  if (!withScores) return Arr(selected.map(([member]) => Bulk(member)));
  if (protocol >= 3) return Arr(selected.map(([member, score]) => Arr([Bulk(member), DoubleV(score)])));
  return Arr(selected.flatMap(([member, score]) => [Bulk(member), Bulk(formatScore(score))]));
}

function applyLimit(selected, limit) {
  if (!limit) return selected;
  const offset = Math.max(0, limit.offset);
  return limit.count < 0 ? selected.slice(offset) : selected.slice(offset, offset + limit.count);
}

function formatSelected(selected, withScores, protocol) {
  if (!withScores) return Arr(selected.map(([member]) => Bulk(member)));
  if (protocol >= 3) return Arr(selected.map(([member, score]) => Arr([Bulk(member), DoubleV(score)])));
  return Arr(selected.flatMap(([member, score]) => [Bulk(member), Bulk(formatScore(score))]));
}

function zsetOrSetMap(store, key) {
  const entry = store.get(key);
  if (!entry) return new Map();
  if (entry.kind === 'zset') return entry.value;
  if (entry.kind === 'set') {
    const map = new Map();
    for (const member of entry.value.keys()) map.set(member, 1);
    return map;
  }
  throw new CommandError(WRONGTYPE);
}

function parseRangeAliasOptions(args, start, { allowWithScores = true } = {}) {
  let withScores = false;
  let limit = null;
  let i = start;
  while (i < args.length) {
    const opt = args[i].toUpperCase();
    if (opt === 'LIMIT') {
      if (i + 2 >= args.length) throw new CommandError(SYNTAX);
      const offset = parseInt64(args[i + 1]);
      const count = parseInt64(args[i + 2]);
      if (offset === null || count === null) throw new CommandError(NOT_INT);
      limit = { offset: Number(offset), count: Number(count) };
      i += 3;
    } else if (opt === 'WITHSCORES') {
      if (!allowWithScores) {
        throw new CommandError('ERR syntax error, WITHSCORES not supported in combination with BYLEX');
      }
      withScores = true;
      i += 1;
    } else {
      throw new CommandError(SYNTAX);
    }
  }
  return { withScores, limit };
}

function zrangeByScoreImpl(ctx, rev) {
  const { args, store, protocol } = ctx;
  const { withScores, limit } = parseRangeAliasOptions(args, 4);
  const min = parseScoreBound(rev ? args[3] : args[2]);
  const max = parseScoreBound(rev ? args[2] : args[3]);
  if (min === null || max === null) throw new CommandError('ERR min or max is not a float');
  const entry = store.get(args[1]);
  if (!entry) return Arr([]);
  const map = expectZset(entry);
  let selected = sortedEntries(map).filter(([, score]) => {
    const low = min.exclusive ? score > min.value : score >= min.value;
    const high = max.exclusive ? score < max.value : score <= max.value;
    return low && high;
  });
  if (rev) selected = [...selected].reverse();
  selected = applyLimit(selected, limit);
  return formatSelected(selected, withScores, protocol);
}

function zrangebyscore(ctx) { return zrangeByScoreImpl(ctx, false); }
function zrevrangebyscore(ctx) { return zrangeByScoreImpl(ctx, true); }

function zrangeByLexImpl(ctx, rev) {
  const { args, store } = ctx;
  const { limit } = parseRangeAliasOptions(args, 4, { allowWithScores: false });
  const min = parseLexBound(rev ? args[3] : args[2]);
  const max = parseLexBound(rev ? args[2] : args[3]);
  if (min === null || max === null) throw new CommandError('ERR min or max not valid string range item');
  const entry = store.get(args[1]);
  if (!entry) return Arr([]);
  const map = expectZset(entry);
  let selected = sortedEntries(map).filter(([member]) => lexMinOk(member, min) && lexMaxOk(member, max));
  if (rev) selected = [...selected].reverse();
  selected = applyLimit(selected, limit);
  return Arr(selected.map(([member]) => Bulk(member)));
}

function zrangebylex(ctx) { return zrangeByLexImpl(ctx, false); }
function zrevrangebylex(ctx) { return zrangeByLexImpl(ctx, true); }

function zremrangebylex({ args, store }) {
  const min = parseLexBound(args[2]);
  const max = parseLexBound(args[3]);
  if (min === null || max === null) throw new CommandError('ERR min or max not valid string range item');
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return Int(0);
  const map = expectZset(entry);
  const victims = [];
  for (const member of map.keys()) {
    if (lexMinOk(member, min) && lexMaxOk(member, max)) victims.push(member);
  }
  for (const member of victims) map.delete(member);
  if (victims.length > 0) {
    if (map.size === 0) store.del(key);
    else store.touch(key);
  }
  return Int(victims.length);
}

function zrangestore({ args, store }) {
  const dest = args[1];
  const src = args[2];
  let byScore = false;
  let byLex = false;
  let rev = false;
  let limit = null;
  let i = 5;
  while (i < args.length) {
    const opt = args[i].toUpperCase();
    if (opt === 'BYSCORE') {
      byScore = true;
      i += 1;
    } else if (opt === 'BYLEX') {
      byLex = true;
      i += 1;
    } else if (opt === 'REV') {
      rev = true;
      i += 1;
    } else if (opt === 'LIMIT') {
      if (i + 2 >= args.length) throw new CommandError(SYNTAX);
      const offset = parseInt64(args[i + 1]);
      const count = parseInt64(args[i + 2]);
      if (offset === null || count === null) throw new CommandError(NOT_INT);
      limit = { offset: Number(offset), count: Number(count) };
      i += 3;
    } else {
      throw new CommandError(SYNTAX);
    }
  }
  if (byScore && byLex) throw new CommandError(SYNTAX);
  if (limit && !byScore && !byLex) {
    throw new CommandError('ERR syntax error, LIMIT is only supported in combination with either BYSCORE or BYLEX');
  }

  let start = 0n;
  let stop = 0n;
  let scoreMin = null;
  let scoreMax = null;
  let lexMin = null;
  let lexMax = null;
  if (byScore) {
    scoreMin = parseScoreBound(rev ? args[4] : args[3]);
    scoreMax = parseScoreBound(rev ? args[3] : args[4]);
    if (scoreMin === null || scoreMax === null) throw new CommandError('ERR min or max is not a float');
  } else if (byLex) {
    lexMin = parseLexBound(rev ? args[4] : args[3]);
    lexMax = parseLexBound(rev ? args[3] : args[4]);
    if (lexMin === null || lexMax === null) throw new CommandError('ERR min or max not valid string range item');
  } else {
    start = parseInt64(args[3]);
    stop = parseInt64(args[4]);
    if (start === null || stop === null) throw new CommandError(NOT_INT);
  }

  const entry = store.get(src);
  if (!entry) {
    store.del(dest);
    return Int(0);
  }
  const map = expectZset(entry);
  let entries = sortedEntries(map);
  let selected;
  if (byScore) {
    selected = entries.filter(([, score]) => {
      const low = scoreMin.exclusive ? score > scoreMin.value : score >= scoreMin.value;
      const high = scoreMax.exclusive ? score < scoreMax.value : score <= scoreMax.value;
      return low && high;
    });
    if (rev) selected = [...selected].reverse();
  } else if (byLex) {
    selected = entries.filter(([member]) => lexMinOk(member, lexMin) && lexMaxOk(member, lexMax));
    if (rev) selected = [...selected].reverse();
  } else {
    entries = rev ? [...entries].reverse() : entries;
    const len = entries.length;
    let s = start < 0n ? len + Number(start) : Number(start);
    let e = stop < 0n ? len + Number(stop) : Number(stop);
    if (s < 0) s = 0;
    if (e >= len) e = len - 1;
    selected = s > e || s >= len ? [] : entries.slice(s, e + 1);
  }
  selected = applyLimit(selected, limit);
  if (selected.length === 0) {
    store.del(dest);
    return Int(0);
  }
  store.put(dest, { kind: 'zset', value: new Map(selected), expiresAt: null });
  return Int(selected.length);
}

function zdiff(ctx) {
  const { args, store, protocol } = ctx;
  const numkeys = parseInt64(args[1]);
  if (numkeys === null) throw new CommandError(NOT_INT);
  if (numkeys < 1n) throw new CommandError("ERR at least 1 input key is needed for 'zdiff' command");
  if (BigInt(args.length - 2) < numkeys) throw new CommandError(SYNTAX);
  const n = Number(numkeys);
  const keys = args.slice(2, 2 + n);
  const rest = args.slice(2 + n);
  let withScores = false;
  if (rest.length > 0) {
    if (rest.length === 1 && rest[0].toUpperCase() === 'WITHSCORES') withScores = true;
    else throw new CommandError(SYNTAX);
  }
  const maps = keys.map((key) => zsetOrSetMap(store, key));
  const others = maps.slice(1);
  const selected = sortedEntries(maps[0]).filter(([member]) => !others.some((map) => map.has(member)));
  return formatSelected(selected, withScores, protocol);
}

function zdiffstore({ args, store }) {
  const dest = args[1];
  const numkeys = parseInt64(args[2]);
  if (numkeys === null) throw new CommandError(NOT_INT);
  if (numkeys < 1n) throw new CommandError("ERR at least 1 input key is needed for 'zdiffstore' command");
  if (BigInt(args.length - 3) < numkeys) throw new CommandError(SYNTAX);
  const n = Number(numkeys);
  if (args.length - 3 !== n) throw new CommandError(SYNTAX);
  const keys = args.slice(3, 3 + n);
  const maps = keys.map((key) => zsetOrSetMap(store, key));
  const others = maps.slice(1);
  const selected = sortedEntries(maps[0]).filter(([member]) => !others.some((map) => map.has(member)));
  if (selected.length === 0) {
    store.del(dest);
    return Int(0);
  }
  store.put(dest, { kind: 'zset', value: new Map(selected), expiresAt: null });
  return Int(selected.length);
}

function zintercard({ args, store }) {
  const numkeys = parseInt64(args[1]);
  if (numkeys === null) throw new CommandError(NOT_INT);
  if (numkeys < 1n) throw new CommandError("ERR at least 1 input key is needed for 'zintercard' command");
  if (BigInt(args.length - 2) < numkeys) throw new CommandError(SYNTAX);
  const n = Number(numkeys);
  const keys = args.slice(2, 2 + n);
  const rest = args.slice(2 + n);
  let limit = 0n;
  if (rest.length > 0) {
    if (rest.length !== 2 || rest[0].toUpperCase() !== 'LIMIT') throw new CommandError(SYNTAX);
    const parsed = parseInt64(rest[1]);
    if (parsed === null || parsed < 0n) throw new CommandError("ERR LIMIT can't be negative");
    limit = parsed;
  }
  const maps = keys.map((key) => zsetOrSetMap(store, key));
  const smallest = maps.reduce((a, b) => (b.size < a.size ? b : a));
  let count = 0;
  for (const member of smallest.keys()) {
    if (maps.every((map) => map.has(member))) {
      count += 1;
      if (limit > 0n && BigInt(count) >= limit) break;
    }
  }
  return Int(count);
}

function zscan({ args, store }) {
  const cursor = parseCursor(args[2]);
  const { pattern, count } = parseCursorOptions(args, 3);
  const entry = store.get(args[1]);
  if (!entry) return Arr([Bulk('0'), Arr([])]);
  const map = expectZset(entry);
  const members = sortedEntries(map).filter(([member]) => globMatch(pattern, member));
  // Small sorted sets are listpack-encoded in Redis and returned in one call.
  const effective = map.size <= 128 ? members.length : count;
  const index = cursor > BigInt(members.length) ? members.length : Number(cursor);
  const batch = members.slice(index, index + effective);
  const next = index + effective >= members.length ? '0' : String(index + effective);
  const flat = [];
  for (const [member, score] of batch) flat.push(Bulk(member), Bulk(formatScore(score)));
  return Arr([Bulk(next), Arr(flat)]);
}

/* ------------------------------------------------------- zset extras */

function zpopBase(ctx, max) {
  const { args, store, protocol } = ctx;
  if (args.length > 3) throw new CommandError(SYNTAX);
  let count = null;
  if (args.length === 3) {
    if (/^\d+$/.test(args[2]) === false) throw new CommandError('ERR value is out of range, must be positive');
    const n = parseInt64(args[2]);
    if (n === null) throw new CommandError('ERR value is out of range, must be positive');
    count = Number(n);
  }
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return Arr([]);
  const map = expectZset(entry);
  let entries = sortedEntries(map);
  if (max) entries = [...entries].reverse();
  const want = count === null ? 1 : count;
  const popped = entries.slice(0, want);
  for (const [member] of popped) map.delete(member);
  if (popped.length > 0) {
    if (map.size === 0) store.del(key);
    else store.touch(key);
  }
  if (count === null) {
    if (popped.length === 0) return Arr([]);
    const [member, score] = popped[0];
    return Arr([Bulk(member), scoreReply(score, protocol)]);
  }
  if (protocol >= 3) return Arr(popped.map(([member, score]) => Arr([Bulk(member), DoubleV(score)])));
  return Arr(popped.flatMap(([member, score]) => [Bulk(member), Bulk(formatScore(score))]));
}

function zpopmin(ctx) { return zpopBase(ctx, false); }
function zpopmax(ctx) { return zpopBase(ctx, true); }

function zrandmember(ctx) {
  const { args, store, protocol } = ctx;
  if (args.length > 4) throw new CommandError(SYNTAX);
  let count = null;
  let withScores = false;
  if (args.length >= 3) {
    const raw = args[2];
    if (/^(0|-?[1-9][0-9]*)$/.test(raw) === false) throw new CommandError(NOT_INT);
    const n = parseInt64(raw);
    if (n === null) throw new CommandError(NOT_INT);
    count = Number(n);
    if (args.length === 4) {
      if (args[3].toUpperCase() !== 'WITHSCORES') throw new CommandError(SYNTAX);
      withScores = true;
    }
  }
  const entry = store.get(args[1]);
  if (!entry) {
    if (count === null) return NullV('bulk');
    return Arr([]);
  }
  const map = expectZset(entry);
  const pairs = sortedEntries(map);
  if (count === null) {
    return Bulk(pairs[Math.floor(Math.random() * pairs.length)][0]);
  }
  if (count === 0) return Arr([]);
  let picked;
  if (count > 0) {
    if (count >= pairs.length) {
      picked = pairs;
    } else {
      const pool = [...pairs];
      for (let i = 0; i < count; i += 1) {
        const j = i + Math.floor(Math.random() * (pool.length - i));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      picked = pool.slice(0, count);
    }
  } else {
    picked = [];
    for (let i = 0; i < -count; i += 1) {
      picked.push(pairs[Math.floor(Math.random() * pairs.length)]);
    }
  }
  if (!withScores) return Arr(picked.map(([member]) => Bulk(member)));
  if (protocol >= 3) return Arr(picked.map(([member, score]) => Arr([Bulk(member), DoubleV(score)])));
  return Arr(picked.flatMap(([member, score]) => [Bulk(member), Bulk(formatScore(score))]));
}

function zlexcount({ args, store }) {
  const min = parseLexBound(args[2]);
  const max = parseLexBound(args[3]);
  if (min === null || max === null) throw new CommandError('ERR min or max not valid string range item');
  const entry = store.get(args[1]);
  if (!entry) return Int(0);
  const map = expectZset(entry);
  let n = 0;
  for (const member of map.keys()) {
    if (lexMinOk(member, min) && lexMaxOk(member, max)) n += 1;
  }
  return Int(n);
}

function zremrangebyrank({ args, store }) {
  const start = parseInt64(args[2]);
  const stop = parseInt64(args[3]);
  if (start === null || stop === null) throw new CommandError(NOT_INT);
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return Int(0);
  const map = expectZset(entry);
  const entries = sortedEntries(map);
  const len = entries.length;
  let s = start < 0n ? len + Number(start) : Number(start);
  let e = stop < 0n ? len + Number(stop) : Number(stop);
  if (s < 0) s = 0;
  if (e >= len) e = len - 1;
  const victims = s > e || s >= len ? [] : entries.slice(s, e + 1);
  for (const [member] of victims) map.delete(member);
  if (victims.length > 0) {
    if (map.size === 0) store.del(key);
    else store.touch(key);
  }
  return Int(victims.length);
}

function zremrangebyscore({ args, store }) {
  const min = parseScoreBound(args[2]);
  const max = parseScoreBound(args[3]);
  if (min === null || max === null) throw new CommandError('ERR min or max is not a float');
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return Int(0);
  const map = expectZset(entry);
  const victims = [];
  for (const [member, score] of map) {
    const low = min.exclusive ? score > min.value : score >= min.value;
    const high = max.exclusive ? score < max.value : score <= max.value;
    if (low && high) victims.push(member);
  }
  for (const member of victims) map.delete(member);
  if (victims.length > 0) {
    if (map.size === 0) store.del(key);
    else store.touch(key);
  }
  return Int(victims.length);
}

function zunioninter(ctx, isInter) {
  const { args, store } = ctx;
  const name = args[0].toLowerCase();
  const dest = args[1];
  const numkeys = parseInt64(args[2]);
  if (numkeys === null) throw new CommandError(NOT_INT);
  if (numkeys < 1n) throw new CommandError(`ERR at least 1 input key is needed for '${name}' command`);
  if (BigInt(args.length - 3) < numkeys) throw new CommandError(SYNTAX);
  const n = Number(numkeys);
  const keys = args.slice(3, 3 + n);
  let i = 3 + n;
  const weights = new Array(n).fill(1);
  let aggregate = 'SUM';
  while (i < args.length) {
    const opt = args[i].toUpperCase();
    if (opt === 'WEIGHTS') {
      if (i + n >= args.length) throw new CommandError(SYNTAX);
      for (let j = 0; j < n; j += 1) {
        const w = parseFloatStrict(args[i + 1 + j]);
        if (w === null) throw new CommandError('ERR weight value is not a float');
        weights[j] = w;
      }
      i += n + 1;
    } else if (opt === 'AGGREGATE') {
      if (i + 1 >= args.length) throw new CommandError(SYNTAX);
      const agg = args[i + 1].toUpperCase();
      if (agg !== 'SUM' && agg !== 'MIN' && agg !== 'MAX') throw new CommandError(SYNTAX);
      aggregate = agg;
      i += 2;
    } else {
      throw new CommandError(SYNTAX);
    }
  }

  const maps = [];
  for (const key of keys) {
    const entry = store.get(key);
    if (!entry) {
      maps.push(new Map());
    } else if (entry.kind === 'zset') {
      maps.push(entry.value);
    } else if (entry.kind === 'set') {
      const asZset = new Map();
      for (const member of entry.value.keys()) asZset.set(member, 1);
      maps.push(asZset);
    } else {
      throw new CommandError(WRONGTYPE);
    }
  }

  const combine = (acc, next) => {
    if (aggregate === 'SUM') return acc + next;
    if (aggregate === 'MIN') return Math.min(acc, next);
    return Math.max(acc, next);
  };
  const result = new Map();
  if (isInter) {
    for (const [member, score] of maps[0]) {
      let acc = score * weights[0];
      let present = true;
      for (let k = 1; k < maps.length; k += 1) {
        if (!maps[k].has(member)) {
          present = false;
          break;
        }
        acc = combine(acc, maps[k].get(member) * weights[k]);
      }
      if (present) result.set(member, acc);
    }
  } else {
    for (let k = 0; k < maps.length; k += 1) {
      for (const [member, score] of maps[k]) {
        const weighted = score * weights[k];
        if (result.has(member)) result.set(member, combine(result.get(member), weighted));
        else result.set(member, weighted);
      }
    }
  }

  if (result.size === 0) {
    store.del(dest);
    return Int(0);
  }
  store.put(dest, { kind: 'zset', value: result, expiresAt: null });
  return Int(result.size);
}

function zunionstore(ctx) { return zunioninter(ctx, false); }
function zinterstore(ctx) { return zunioninter(ctx, true); }

function swapdb({ args, server }) {
  const parseIndex = (text, which) => {
    const n = parseInt64(text);
    if (n === null) throw new CommandError(`ERR invalid ${which} DB index`);
    if (n < 0n || n > 15n) throw new CommandError('ERR DB index is out of range');
    return Number(n);
  };
  const first = parseIndex(args[1], 'first');
  const second = parseIndex(args[2], 'second');
  if (first === second) return Simple('OK');
  const a = server.stores[first];
  const b = server.stores[second];
  // Redis signals watched keys that exist in either DB before swapping.
  for (const key of a.data.keys()) a.touch(key);
  for (const key of b.data.keys()) b.touch(key);
  const data = a.data;
  a.data = b.data;
  b.data = data;
  const versions = a.versions;
  a.versions = b.versions;
  b.versions = versions;
  return Simple('OK');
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

async function exec({ client, server, execute }) {
  if (!client.multi) throw new CommandError('ERR EXEC without MULTI');
  const tx = client.multi;
  client.multi = null;
  const watched = [...client.watched.values()];
  client.watched.clear();
  const casDirty = watched.some((entry) => server.stores[entry.db].version(entry.key) !== entry.version);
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
  for (const key of args.slice(1)) {
    client.watched.set(`${client.db}\u0000${key}`, { db: client.db, key, version: store.version(key) });
  }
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
    } else if (opt === 'NOVALUES') {
      if (!allowNoValues) throw new CommandError('ERR NOVALUES option can only be used in HSCAN');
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
  if (sub === 'SETINFO') {
    if (args.length < 4 || (args.length - 2) % 2 !== 0) {
      throw new CommandError("ERR wrong number of arguments for 'client|setinfo' command");
    }
    return Simple('OK');
  }
  if (sub === 'SETNAME') {
    if (args.length !== 3) throw new CommandError("ERR wrong number of arguments for 'client|setname' command");
    const name = args[2];
    if (name !== '') {
      for (let i = 0; i < name.length; i += 1) {
        const code = name.charCodeAt(i);
        if (code < 33 || code > 126) {
          throw new CommandError('ERR Client names cannot contain spaces, newlines or special characters.');
        }
      }
    }
    client.name = name === '' ? null : name;
    return Simple('OK');
  }
  if (sub === 'GETNAME') {
    if (args.length !== 2) throw new CommandError("ERR wrong number of arguments for 'client|getname' command");
    return client.name === null ? NullV('bulk') : Bulk(client.name);
  }
  if (sub === 'ID') {
    if (args.length !== 2) throw new CommandError("ERR wrong number of arguments for 'client|id' command");
    return Int(client.id);
  }
  throw new CommandError(
    `ERR Unknown subcommand or wrong number of arguments for '${args[1]}'. Try CLIENT HELP.`,
  );
}

function checkDbIndex(text) {
  const n = parseInt64(text);
  if (n === null) throw new CommandError(NOT_INT);
  if (n < 0n || n > 15n) throw new CommandError('ERR DB index is out of range');
  return Number(n);
}

function select({ args, client }) {
  client.db = checkDbIndex(args[1]);
  return Simple('OK');
}

function checkFlushArgs(args) {
  if (args.length > 2) throw new CommandError(SYNTAX);
  if (args.length === 2) {
    const mode = args[1].toUpperCase();
    if (mode !== 'ASYNC' && mode !== 'SYNC') throw new CommandError(SYNTAX);
  }
}

function flushall({ args, server }) {
  checkFlushArgs(args);
  for (const dbStore of server.stores) dbStore.clear();
  return Simple('OK');
}

function flushdb({ args, store }) {
  checkFlushArgs(args);
  store.clear();
  return Simple('OK');
}

function dbsize({ store }) {
  return Int(store.size());
}

function keys({ args, store }) {
  const pattern = args[1];
  return Arr(store.keys().filter((key) => globMatch(pattern, key)).map((key) => Bulk(key)));
}

function randomkey({ store }) {
  const all = store.keys();
  if (all.length === 0) return NullV('bulk');
  return Bulk(all[Math.floor(Math.random() * all.length)]);
}

function cloneValue(kind, value) {
  switch (kind) {
    case 'list': return [...value];
    case 'hash':
    case 'set':
    case 'zset': return new Map(value);
    default: return value;
  }
}

function move({ args, store, server, client }) {
  const targetDb = checkDbIndex(args[2]);
  if (targetDb === client.db) throw new CommandError('ERR source and destination objects are the same');
  const key = args[1];
  const entry = store.get(key);
  if (!entry) return Int(0);
  const target = server.stores[targetDb];
  if (target.get(key)) return Int(0);
  target.put(key, { kind: entry.kind, value: entry.value, expiresAt: entry.expiresAt });
  store.del(key);
  return Int(1);
}

function copy({ args, store, server, client }) {
  const source = args[1];
  const dest = args[2];
  let targetDb = client.db;
  let replace = false;
  let i = 3;
  while (i < args.length) {
    const opt = args[i].toUpperCase();
    if (opt === 'DB') {
      if (i + 1 >= args.length) throw new CommandError(SYNTAX);
      targetDb = checkDbIndex(args[i + 1]);
      i += 2;
    } else if (opt === 'REPLACE') {
      replace = true;
      i += 1;
    } else {
      throw new CommandError(SYNTAX);
    }
  }
  if (targetDb === client.db && source === dest) {
    throw new CommandError('ERR source and destination objects are the same');
  }
  const entry = store.get(source);
  if (!entry) return Int(0);
  const target = server.stores[targetDb];
  if (target.get(dest) && !replace) return Int(0);
  target.put(dest, {
    kind: entry.kind,
    value: cloneValue(entry.kind, entry.value),
    expiresAt: entry.expiresAt,
  });
  return Int(1);
}

function reset({ client, server }) {
  client.multi = null;
  client.watched.clear();
  for (const ch of [...client.channels]) server.unsubscribe(client, ch);
  for (const pattern of [...client.patterns]) server.punsubscribe(client, pattern);
  client.protocol = 2;
  client.db = 0;
  client.name = null;
  return Simple('RESET');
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
  getdel: { arity: 2, fn: getdel },
  getex: { arity: -2, fn: getex },
  setrange: { arity: 4, fn: setrange },
  getrange: { arity: 4, fn: getrange },
  msetnx: { arity: -3, fn: msetnx },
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
  zadd: { arity: -4, fn: zadd },
  zscore: { arity: 3, fn: zscore },
  zcard: { arity: 2, fn: zcard },
  zcount: { arity: 4, fn: zcount },
  zrank: { arity: -3, fn: zrank },
  zrevrank: { arity: -3, fn: zrevrank },
  zrange: { arity: -4, fn: zrange },
  zrem: { arity: -3, fn: zrem },
  zincrby: { arity: 4, fn: zincrby },
  zscan: { arity: -3, fn: zscan },
  zrangebyscore: { arity: -4, fn: zrangebyscore },
  zrevrangebyscore: { arity: -4, fn: zrevrangebyscore },
  zrangebylex: { arity: -4, fn: zrangebylex },
  zrevrangebylex: { arity: -4, fn: zrevrangebylex },
  zremrangebylex: { arity: 4, fn: zremrangebylex },
  zrangestore: { arity: -5, fn: zrangestore },
  zdiff: { arity: -3, fn: zdiff },
  zdiffstore: { arity: -4, fn: zdiffstore },
  zintercard: { arity: -3, fn: zintercard },
  zpopmin: { arity: -2, fn: zpopmin },
  zpopmax: { arity: -2, fn: zpopmax },
  zrandmember: { arity: -2, fn: zrandmember },
  zlexcount: { arity: 4, fn: zlexcount },
  zremrangebyrank: { arity: 4, fn: zremrangebyrank },
  zremrangebyscore: { arity: 4, fn: zremrangebyscore },
  zunionstore: { arity: -4, fn: zunionstore },
  zinterstore: { arity: -4, fn: zinterstore },
  swapdb: { arity: 3, fn: swapdb },
  ttl: { arity: 2, fn: ttl },
  pttl: { arity: 2, fn: pttl },
  persist: { arity: 2, fn: persist },
  expireat: { arity: 3, fn: expireat },
  pexpire: { arity: 3, fn: pexpire },
  expiretime: { arity: 2, fn: expiretime },
  pexpiretime: { arity: 2, fn: pexpiretime },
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
  ltrim: { arity: 4, fn: ltrim },
  linsert: { arity: 5, fn: linsert },
  lpos: { arity: -3, fn: lpos },
  lmove: { arity: 5, fn: lmove },
  rpoplpush: { arity: 3, fn: rpoplpush },
  blpop: { arity: -3, fn: blpop },
  brpop: { arity: -3, fn: brpop },
  sadd: { arity: -3, fn: sadd },
  srem: { arity: -3, fn: srem },
  smembers: { arity: 2, fn: smembers },
  sismember: { arity: 3, fn: sismember },
  scard: { arity: 2, fn: scard },
  sinter: { arity: -2, fn: sinter },
  sinterstore: { arity: -3, fn: sinterstore },
  sunion: { arity: -2, fn: sunion },
  sunionstore: { arity: -3, fn: sunionstore },
  sdiff: { arity: -2, fn: sdiff },
  sdiffstore: { arity: -3, fn: sdiffstore },
  smove: { arity: 4, fn: smove },
  spop: { arity: -2, fn: spop },
  srandmember: { arity: -2, fn: srandmember },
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
  flushdb: { arity: -1, fn: flushdb },
  dbsize: { arity: 1, fn: dbsize },
  keys: { arity: 2, fn: keys },
  randomkey: { arity: 1, fn: randomkey },
  move: { arity: 3, fn: move },
  copy: { arity: -3, fn: copy },
  reset: { arity: 1, fn: reset },
  command: { arity: -1, fn: command },
  info: { arity: -1, fn: info },
};

export { Err };
