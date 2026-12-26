// In-memory keyspace with lazy expiry, a sampled active-expiry tick, per-key
// modification versions (for WATCH) and an injectable clock.

// One global counter so versions are unique across databases (SWAPDB relies
// on this: a key moved in from another DB can never reuse a watched version).
let VERSION_CLOCK = 0;

export class Store {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.data = new Map();
    this.versions = new Map();
    this.clock = 0;
    this.cursor = 0;
  }

  /** Bump the modification version of a key (called on every write). */
  touch(key) {
    this.clock += 1;
    VERSION_CLOCK += 1;
    this.versions.set(key, VERSION_CLOCK);
  }

  /** Current modification version; 0 means never written. */
  version(key) {
    return this.versions.get(key) ?? 0;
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
      this.touch(key);
      return null;
    }
    return entry;
  }

  put(key, entry) {
    this.data.set(key, { kind: entry.kind, value: entry.value, expiresAt: entry.expiresAt ?? null });
    this.touch(key);
    return true;
  }

  del(key) {
    const entry = this.get(key);
    if (!entry) return false;
    this.data.delete(key);
    this.touch(key);
    return true;
  }

  clear() {
    // Redis only signals watched keys that exist at flush time.
    for (const key of this.data.keys()) this.touch(key);
    const n = this.data.size;
    this.data.clear();
    this.cursor = 0;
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

  /**
   * Active expiry cycle, separate from lazy expiry on read. Samples up to
   * `sample` keys that carry a TTL, starting from a rotating cursor, deletes
   * those already expired and repeats (up to `passes`) while more than 25% of
   * the sampled keys were expired — a small deterministic take on Redis'
   * activeExpireCycle heuristic. Returns the number of keys removed.
   */
  expireTick({ sample = 20, passes = 16 } = {}) {
    const limit = Math.max(1, Number(sample) || 20);
    let removed = 0;
    for (let pass = 0; pass < passes; pass += 1) {
      const candidates = [];
      for (const [key, entry] of this.data) {
        if (entry.expiresAt !== null) candidates.push(key);
      }
      if (candidates.length === 0) break;

      const take = Math.min(limit, candidates.length);
      const start = this.cursor % candidates.length;
      const picked = [];
      for (let i = 0; i < take; i += 1) picked.push(candidates[(start + i) % candidates.length]);
      this.cursor = (start + take) % candidates.length;

      const now = this.now();
      let expired = 0;
      for (const key of picked) {
        const entry = this.data.get(key);
        if (entry && entry.expiresAt !== null && entry.expiresAt <= now) {
          this.data.delete(key);
          this.touch(key);
          expired += 1;
        }
      }
      removed += expired;
      if (expired * 4 <= picked.length) break;
    }
    return removed;
  }
}
