/**
 * Bounded in-memory store with LRU eviction and TTL expiry.
 * Map iteration order = insertion order, so re-inserting on read makes the first key the least recently used.
 * Memory is bounded by maxEntries × (largest plan); data is lost on restart by design (documented limitation).
 */
export class RouteStore {
  #map = new Map();
  #max;
  #ttl;
  #now;

  constructor({ maxEntries = 200, ttlMs = 3_600_000, now = Date.now } = {}) {
    this.#max = maxEntries;
    this.#ttl = ttlMs;
    this.#now = now;
  }

  get size() {
    return this.#map.size;
  }

  set(id, value) {
    this.#map.delete(id);
    this.#map.set(id, { value, expiresAt: this.#now() + this.#ttl });
    this.#evict();
  }

  get(id) {
    const entry = this.#map.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= this.#now()) {
      this.#map.delete(id);
      return null;
    }
    this.#map.delete(id);
    this.#map.set(id, entry);
    return entry.value;
  }

  #evict() {
    const now = this.#now();
    for (const [id, entry] of this.#map) {
      if (this.#map.size > this.#max || entry.expiresAt <= now) this.#map.delete(id);
      else break; // oldest remaining entry is valid and we're within the limit
    }
  }
}
