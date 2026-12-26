import { createServer } from '../src/server.js';
import { connect } from '../src/client.js';

/** Start a server on an ephemeral port and hand out connected clients. */
export async function start(options = {}) {
  const server = await createServer(options).listen(0);
  const clients = [];
  const client = async () => {
    const c = await connect({ port: server.port });
    clients.push(c);
    return c;
  };
  const close = async () => {
    for (const c of clients) {
      try { await c.close(); } catch { /* already closed */ }
    }
    await server.close();
  };
  return { server, client, close };
}

export const text = (frame) => frame.raw.toString('utf8');
