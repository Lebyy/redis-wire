// TCP server: per-client command queue (pipelining in order), RESP protocol
// negotiation, MULTI/EXEC transactions, pub/sub + pattern fan-out and blocking
// list pops.

import net from 'node:net';
import { encode, parseBuffer, frameToArgs, Err, NullV, PushV, Bulk, Arr, Simple } from './resp.js';
import { Store } from './store.js';
import { table, CommandError } from './commands.js';
import { globMatch } from './glob.js';

const SUBSCRIBED_ALLOWED = new Set([
  'subscribe', 'unsubscribe', 'psubscribe', 'punsubscribe', 'ping', 'quit', 'reset',
]);

// Commands that run immediately (never queued) while a MULTI is open.
const TX_CONTROL = new Set(['multi', 'exec', 'discard', 'watch', 'reset']);

const AGGREGATE_START = new Set(['+', '-', ':', '$', '*', '%', '~', '>', ',', '#', '_', '(', '=', '!']);

/** Inline protocol: `SET k "v"` lines, split the way redis-cli splits them. */
function tokenizeInline(line) {
  const out = [];
  const re = /"((?:[^"]|\\")*)"|(\S+)/g;
  let m;
  while ((m = re.exec(line)) !== null) {
    out.push(m[1] !== undefined ? m[1].replace(/\\"/g, '"') : m[2]);
  }
  return out;
}

function unknownCommand(args) {
  const rest = args.slice(1).map((a) => `'${a}' `).join('');
  return rest
    ? `ERR unknown command '${args[0]}', with args beginning with: ${rest}`
    : `ERR unknown command '${args[0]}'`;
}

export function createServer(options = {}) {
  const now = options.now ?? Date.now;
  const stores = Array.from({ length: 16 }, () => new Store({ now }));
  const store = stores[0];
  const clients = new Set();
  const channels = new Map();
  const patterns = new Map();
  const waiters = new Map();
  let nextClientId = 1;

  const server = net.createServer((socket) => attach(socket));
  const api = { store, stores, port: null, host: '127.0.0.1', connections: 0 };

  /* ------------------------------------------------------------ pub/sub */

  const totalSubs = (client) => client.channels.size + client.patterns.size;

  api.subscribe = (client, channel) => {
    client.channels.add(channel);
    if (!channels.has(channel)) channels.set(channel, new Set());
    channels.get(channel).add(client);
    return totalSubs(client);
  };

  api.unsubscribe = (client, channel) => {
    client.channels.delete(channel);
    const set = channels.get(channel);
    if (set) {
      set.delete(client);
      if (set.size === 0) channels.delete(channel);
    }
    return totalSubs(client);
  };

  api.psubscribe = (client, pattern) => {
    client.patterns.add(pattern);
    if (!patterns.has(pattern)) patterns.set(pattern, new Set());
    patterns.get(pattern).add(client);
    return totalSubs(client);
  };

  api.punsubscribe = (client, pattern) => {
    client.patterns.delete(pattern);
    const set = patterns.get(pattern);
    if (set) {
      set.delete(client);
      if (set.size === 0) patterns.delete(pattern);
    }
    return totalSubs(client);
  };

  api.expireTick = (overrides = {}) => {
    let removed = 0;
    for (const dbStore of stores) {
      removed += dbStore.expireTick({ sample: options.activeExpiry?.sample ?? 20, ...overrides });
    }
    return removed;
  };

  api.publish = (channel, message) => {
    let delivered = 0;
    const subs = channels.get(channel);
    if (subs) {
      for (const client of subs) {
        if (client.closed) continue;
        delivered += 1;
        // Deliver after the publisher's own reply is written, like real Redis.
        setImmediate(() => {
          if (client.closed) return;
          client.socket.write(encode(PushV([Bulk('message'), Bulk(channel), Bulk(message)]), client.protocol));
        });
      }
    }
    for (const [pattern, set] of patterns) {
      if (!globMatch(pattern, channel)) continue;
      for (const client of set) {
        if (client.closed) continue;
        delivered += 1;
        setImmediate(() => {
          if (client.closed) return;
          client.socket.write(encode(
            PushV([Bulk('pmessage'), Bulk(pattern), Bulk(channel), Bulk(message)]),
            client.protocol,
          ));
        });
      }
    }
    return delivered;
  };

  /* ------------------------------------------------------------ blocking */

  function serveWaiters(key) {
    const list = waiters.get(key);
    if (!list) return;
    for (const waiter of [...list]) {
      if (waiter.done) continue;
      const entry = store.get(key);
      if (!entry || entry.kind !== 'list' || entry.value.length === 0) return;
      const value = waiter.kind === 'left' ? entry.value.shift() : entry.value.pop();
      store.touch(key);
      if (entry.value.length === 0) store.del(key);
      waiter.finish(Arr([Bulk(key), Bulk(value)]));
    }
  }

  api.block = (keys, kind, timeoutMs, client) => new Promise((resolve) => {
    const waiter = { keys, kind, done: false, timer: null };
    waiter.finish = (reply) => {
      if (waiter.done) return;
      waiter.done = true;
      if (waiter.timer) clearTimeout(waiter.timer);
      for (const k of keys) {
        const list = waiters.get(k);
        if (!list) continue;
        const i = list.indexOf(waiter);
        if (i >= 0) list.splice(i, 1);
        if (list.length === 0) waiters.delete(k);
      }
      resolve(reply);
    };
    if (timeoutMs > 0) waiter.timer = setTimeout(() => waiter.finish(NullV('array')), timeoutMs);
    for (const k of keys) {
      if (!waiters.has(k)) waiters.set(k, []);
      waiters.get(k).push(waiter);
    }
  });

  /* ------------------------------------------------------------ dispatch */

  /** Validate command name + arity; returns {name, cmd} or {error}. */
  function lookup(args) {
    const name = args[0].toLowerCase();
    const cmd = table[name];
    if (!cmd) return { error: unknownCommand(args) };
    if (cmd.arity > 0 ? args.length !== cmd.arity : args.length < -cmd.arity) {
      return { error: `ERR wrong number of arguments for '${name}' command` };
    }
    return { name, cmd };
  }

  /** Run a command (no MULTI queueing, no subscribe-mode checks). */
  async function execute(client, args) {
    const found = lookup(args);
    if (found.error) return Err(found.error);
    try {
      const result = await found.cmd.fn({
        args, client, server: api, protocol: client.protocol, store: stores[client.db], execute,
      });
      if (/^(l|r)push$/.test(found.name)) serveWaiters(args[1]);
      return result;
    } catch (error) {
      if (error instanceof CommandError) return Err(error.message);
      throw error;
    }
  }

  async function runCommand(client, args) {
    const name = args[0].toLowerCase();

    if (client.protocol === 2 && totalSubs(client) > 0 && !SUBSCRIBED_ALLOWED.has(name)) {
      return Err(`ERR Can't execute '${name}': only (P|S)SUBSCRIBE / (P|S)UNSUBSCRIBE / PING / QUIT / RESET are allowed in this context`);
    }

    if (client.multi && !TX_CONTROL.has(name)) {
      const found = lookup(args);
      if (found.error) {
        client.multi.dirty = true;
        return Err(found.error);
      }
      client.multi.queue.push(args);
      return Simple('QUEUED');
    }

    return execute(client, args);
  }

  function writeReply(client, reply) {
    if (client.closed) return;
    if (reply && Array.isArray(reply.__multi)) {
      for (const item of reply.__multi) client.socket.write(encode(item, client.protocol));
      return;
    }
    client.socket.write(encode(reply, client.protocol));
  }

  /* -------------------------------------------------------------- client */

  function attach(socket) {
    const client = {
      id: nextClientId++,
      socket,
      protocol: 2,
      db: 0,
      name: null,
      channels: new Set(),
      patterns: new Set(),
      multi: null,
      watched: new Map(),
      buffer: Buffer.alloc(0),
      queue: Promise.resolve(),
      closed: false,
    };
    clients.add(client);
    api.connections = clients.size;

    const cleanup = () => {
      if (client.closed) return;
      client.closed = true;
      clients.delete(client);
      api.connections = clients.size;
      for (const ch of [...client.channels]) api.unsubscribe(client, ch);
      for (const p of [...client.patterns]) api.punsubscribe(client, p);
    };

    socket.on('close', cleanup);
    socket.on('error', () => {});

    const enqueue = (args) => {
      client.queue = client.queue.then(async () => {
        if (client.closed) return;
        let reply;
        try {
          reply = await runCommand(client, args);
        } catch (error) {
          reply = Err('ERR internal error');
          // eslint-disable-next-line no-console
          console.error(error);
        }
        writeReply(client, reply);
        if (args[0].toLowerCase() === 'quit') socket.end();
      });
    };

    socket.on('data', (chunk) => {
      client.buffer = Buffer.concat([client.buffer, chunk]);
      for (;;) {
        if (client.buffer.length === 0) break;
        const first = String.fromCharCode(client.buffer[0]);

        if (AGGREGATE_START.has(first)) {
          let parsed;
          try {
            parsed = parseBuffer(client.buffer);
          } catch (error) {
            socket.write(encode(Err(`ERR Protocol error: ${error.message}`), client.protocol));
            socket.end();
            return;
          }
          client.buffer = parsed.rest;
          for (const frame of parsed.frames) {
            const args = frameToArgs(frame);
            if (!args || args.length === 0) {
              socket.write(encode(Err('ERR Protocol error: expected array of bulk strings'), client.protocol));
              socket.end();
              return;
            }
            enqueue(args);
          }
          break; // parseBuffer already consumed every complete frame
        }

        // inline command line
        const nl = client.buffer.indexOf('\r\n');
        if (nl === -1) break;
        const line = client.buffer.subarray(0, nl).toString('utf8');
        client.buffer = client.buffer.subarray(nl + 2);
        const args = tokenizeInline(line.trim());
        if (args.length === 0) continue;
        enqueue(args);
      }
    });
  }

  /* ---------------------------------------------------------- lifecycle */

  const expiryIntervalMs = options.activeExpiry?.intervalMs ?? 0;
  if (expiryIntervalMs > 0) {
    const timer = setInterval(() => api.expireTick(), expiryIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    api.expiryTimer = timer;
  }

  api.listen = (port = 0, host = '127.0.0.1') => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      api.port = server.address().port;
      api.host = host;
      resolve(api);
    });
  });

  api.close = async () => {
    if (api.expiryTimer) clearInterval(api.expiryTimer);
    for (const list of [...waiters.values()]) for (const waiter of [...list]) waiter.finish(NullV('array'));
    waiters.clear();
    for (const client of [...clients]) client.socket.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
  };

  api.address = () => ({ host: api.host, port: api.port });

  return api;
}
