// RESP2 / RESP3 parser and encoder. Zero dependencies, Node >= 20.

export class ProtocolError extends Error {}

/* ---------------------------------------------------------------- encoder */

export const Simple = (value) => ({ __resp: 'simple', value });
export const Err = (value) => ({ __resp: 'error', value });
export const Bulk = (value) => ({ __resp: 'bulk', value });
export const Int = (value) => ({ __resp: 'integer', value });
export const BoolV = (value) => ({ __resp: 'bool', value });
export const DoubleV = (value) => ({ __resp: 'double', value });
export const NullV = (kind = 'bulk') => ({ __resp: 'null', kind });
export const Arr = (items) => ({ __resp: 'array', value: items });
export const MapV = (pairs) => ({ __resp: 'map', value: pairs });
export const SetV = (items) => ({ __resp: 'set', value: items });
export const PushV = (items) => ({ __resp: 'push', value: items });
export const Verbatim = (format, value) => ({ __resp: 'verbatim', format, value });
export const BigNum = (value) => ({ __resp: 'bignum', value });

function bulkBody(value) {
  const b = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  return Buffer.concat([Buffer.from(`$${b.length}\r\n`, 'utf8'), b, Buffer.from('\r\n')]);
}

export function encode(value, protocol = 2) {
  if (value === null || value === undefined) {
    if (protocol >= 3) return Buffer.from('_\r\n');
    return Buffer.from('$-1\r\n');
  }
  if (Buffer.isBuffer(value) || typeof value === 'string') return bulkBody(value);
  if (typeof value === 'number') return Buffer.from(`:${value}\r\n`);
  if (typeof value === 'boolean') {
    if (protocol >= 3) return Buffer.from(value ? '#t\r\n' : '#f\r\n');
    return Buffer.from(value ? ':1\r\n' : ':0\r\n');
  }
  if (Array.isArray(value)) {
    return Buffer.concat([Buffer.from(`*${value.length}\r\n`), ...value.map((v) => encode(v, protocol))]);
  }
  if (!value.__resp) throw new TypeError('cannot encode value');

  switch (value.__resp) {
    case 'simple':
      return Buffer.from(`+${value.value}\r\n`, 'utf8');
    case 'error':
      return Buffer.from(`-${value.value}\r\n`, 'utf8');
    case 'bulk':
      return bulkBody(value.value);
    case 'integer':
      return Buffer.from(`:${value.value}\r\n`, 'utf8');
    case 'bool':
      if (protocol >= 3) return Buffer.from(value.value ? '#t\r\n' : '#f\r\n');
      return Buffer.from(value.value ? ':1\r\n' : ':0\r\n');
    case 'double': {
      const n = value.value;
      const text = Number.isNaN(n) ? 'nan' : n === Infinity ? 'inf' : n === -Infinity ? '-inf' : String(n);
      if (protocol >= 3) return Buffer.from(`,${text}\r\n`, 'utf8');
      return bulkBody(text);
    }
    case 'null':
      if (protocol >= 3) return Buffer.from('_\r\n');
      return Buffer.from(value.kind === 'array' ? '*-1\r\n' : '$-1\r\n');
    case 'array':
      return Buffer.concat([Buffer.from(`*${value.value.length}\r\n`), ...value.value.map((v) => encode(v, protocol))]);
    case 'map': {
      if (protocol >= 3) {
        const parts = [Buffer.from(`%${value.value.length}\r\n`)];
        for (const [k, v] of value.value) parts.push(encode(k, protocol), encode(v, protocol));
        return Buffer.concat(parts);
      }
      const flat = [];
      for (const [k, v] of value.value) flat.push(k, v);
      return encode(flat, protocol);
    }
    case 'set': {
      const parts = [Buffer.from(`${protocol >= 3 ? '~' : '*'}${value.value.length}\r\n`)];
      for (const v of value.value) parts.push(encode(v, protocol));
      return Buffer.concat(parts);
    }
    case 'push': {
      const parts = [Buffer.from(`${protocol >= 3 ? '>' : '*'}${value.value.length}\r\n`)];
      for (const v of value.value) parts.push(encode(v, protocol));
      return Buffer.concat(parts);
    }
    case 'verbatim': {
      const body = Buffer.from(String(value.value), 'utf8');
      if (protocol >= 3) {
        const head = Buffer.from(`=${body.length + 4}\r\n${value.format}:`, 'utf8');
        return Buffer.concat([head, body, Buffer.from('\r\n')]);
      }
      return bulkBody(body);
    }
    case 'bignum':
      if (protocol >= 3) return Buffer.from(`(${value.value}\r\n`, 'utf8');
      return bulkBody(value.value);
    default:
      throw new TypeError(`unknown resp wrapper: ${value.__resp}`);
  }
}

/* ---------------------------------------------------------------- parser */

function parseAt(buf, off, depth = 0) {
  if (off >= buf.length) return null;
  if (depth > 64) throw new ProtocolError('nesting too deep');
  const tag = String.fromCharCode(buf[off]);
  const nl = buf.indexOf('\r\n', off + 1);
  if (nl === -1) return null;
  const head = buf.subarray(off + 1, nl).toString('utf8');
  const afterHead = nl + 2;

  switch (tag) {
    case '+':
      return { frame: { type: 'simple', value: head }, next: afterHead };
    case '-':
      return { frame: { type: 'error', value: head }, next: afterHead };
    case ':': {
      const n = Number(head);
      if (!Number.isFinite(n)) throw new ProtocolError('invalid integer');
      return { frame: { type: 'integer', value: n }, next: afterHead };
    }
    case ',':
      return { frame: { type: 'double', value: Number(head) }, next: afterHead };
    case '#':
      return { frame: { type: 'bool', value: head === 't' }, next: afterHead };
    case '_':
      return { frame: { type: 'null', value: null }, next: afterHead };
    case '(':
      return { frame: { type: 'bignum', value: head }, next: afterHead };
    case '$':
    case '!':
    case '=': {
      const len = Number(head);
      if (!Number.isInteger(len)) throw new ProtocolError('invalid bulk length');
      const type = tag === '$' ? 'bulk' : tag === '!' ? 'bloberror' : 'verbatim';
      if (len === -1) return { frame: { type, value: null }, next: afterHead };
      if (len < 0) throw new ProtocolError('invalid bulk length');
      if (afterHead + len + 2 > buf.length) return null;
      const data = buf.subarray(afterHead, afterHead + len);
      let value = data.toString('utf8');
      if (type === 'verbatim') {
        const colon = value.indexOf(':');
        value = colon === -1 ? value : value.slice(colon + 1);
      }
      return { frame: { type, value }, next: afterHead + len + 2 };
    }
    case '*':
    case '~':
    case '>': {
      const count = Number(head);
      if (!Number.isInteger(count)) throw new ProtocolError('invalid aggregate length');
      if (count === -1) return { frame: { type: 'array', value: null }, next: afterHead };
      if (count < 0) throw new ProtocolError('invalid aggregate length');
      const items = [];
      let p = afterHead;
      for (let i = 0; i < count; i++) {
        const r = parseAt(buf, p, depth + 1);
        if (!r) return null;
        items.push(r.frame);
        p = r.next;
      }
      const type = tag === '*' ? 'array' : tag === '~' ? 'set' : 'push';
      return { frame: { type, value: items }, next: p };
    }
    case '%': {
      const count = Number(head);
      if (!Number.isInteger(count) || count < 0) throw new ProtocolError('invalid map length');
      const pairs = [];
      let p = afterHead;
      for (let i = 0; i < count; i++) {
        const k = parseAt(buf, p, depth + 1);
        if (!k) return null;
        const v = parseAt(buf, k.next, depth + 1);
        if (!v) return null;
        pairs.push([k.frame, v.frame]);
        p = v.next;
      }
      return { frame: { type: 'map', value: pairs }, next: p };
    }
    default:
      throw new ProtocolError(`unknown RESP type byte ${JSON.stringify(tag)}`);
  }
}

/** Parse as many complete frames as possible. Returns { frames, rest }. */
export function parseBuffer(buffer) {
  const frames = [];
  let off = 0;
  for (;;) {
    const r = parseAt(buffer, off);
    if (!r) break;
    frames.push({ ...r.frame, raw: buffer.subarray(off, r.next) });
    off = r.next;
  }
  return { frames, rest: buffer.subarray(off) };
}

/** Decode an inbound command frame into string arguments, or null if invalid. */
export function frameToArgs(frame) {
  if (!frame || frame.type !== 'array' || !Array.isArray(frame.value)) return null;
  const args = [];
  for (const item of frame.value) {
    if (item.type === 'bulk' || item.type === 'simple') {
      if (item.value === null) return null;
      args.push(String(item.value));
    } else if (item.type === 'integer') {
      args.push(String(item.value));
    } else {
      return null;
    }
  }
  return args;
}

export function encodeCommand(args) {
  const parts = [Buffer.from(`*${args.length}\r\n`, 'utf8')];
  for (const arg of args) {
    const b = Buffer.isBuffer(arg) ? arg : Buffer.from(String(arg), 'utf8');
    parts.push(Buffer.from(`$${b.length}\r\n`, 'utf8'), b, Buffer.from('\r\n'));
  }
  return Buffer.concat(parts);
}
