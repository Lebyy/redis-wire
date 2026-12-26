// In-memory keyspace with lazy expiry and an injectable clock.

export class Store {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.data = new Map();
  }

  #isLive(entry) {
    return entry.expiresAt === null || entry.expiresAt > this.now();
  }

  /** Returns the live entry for key, dropping it if it has expired. */
  get(key) {
    const entry = this.data.get(key);
    if (!entry) return null;
    if (!this.#isLive(entry)) {
      this.data.delete(key);
      return null;
    }
    return entry;
  }

  put(key, entry) {
    this.data.set(key, { kind: entry.kind, value: entry.value, expiresAt: entry.expiresAt ?? null });
    return true;
  }

  del(key) {
    const entry = this.get(key);
    if (!entry) return false;
    this.data.delete(key);
    return true;
  }

  clear() {
    const n = this.data.size;
    this.data.clear();
    return n;
  }

  /** Remaining TTL in ms, or null when the key has none, or undefined when missing. */
  ttlMs(key) {
    const entry = this.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt === null) return null;
    return entry.expiresAt - this.now();
  }

  keys() {
    const out = [];
    for (const key of [...this.data.keys()]) if (this.get(key)) out.push(key);
    return out;
  }

  size() {
    let n = 0;
    for (const key of [...this.data.keys()]) if (this.get(key)) n += 1;
    return n;
  }
}
