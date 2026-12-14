/**
 * Minimal client for the OSRM HTTP API (https://project-osrm.org/docs/v5.24.0/api/).
 *
 * Defaults target the free public demo server (router.project-osrm.org). That server is a best-effort demo:
 * no SLA, "excessive use is not allowed", and requests must carry a User-Agent that identifies the application.
 * So this client:
 *   - sends an identifying User-Agent,
 *   - spaces request starts by `minIntervalMs` (default 1 s) across the whole process,
 *   - caches results (LRU + TTL) so re-running the same plan does not hit the server again,
 *   - times out every request (`timeoutMs`) and turns every failure into an OsrmError.
 * Point `baseUrl` at a self-hosted OSRM (Docker) for anything beyond personal projects and demos.
 */
export class OsrmError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'OsrmError';
    this.status = status;
    this.code = code;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class OsrmClient {
  #fetch;
  #now;
  #queue = Promise.resolve();
  #lastStart = -Infinity;
  #cache = new Map();

  constructor(options, { fetchImpl = globalThis.fetch, now = Date.now } = {}) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.profile = options.profile ?? 'driving';
    this.userAgent = options.userAgent;
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.minIntervalMs = options.minIntervalMs ?? 1000;
    this.maxTableLocations = options.maxTableLocations ?? 100;
    this.maxRouteWaypoints = Math.max(2, options.maxRouteWaypoints ?? 100);
    this.cacheSize = options.cacheSize ?? 100;
    this.cacheTtlMs = options.cacheTtlMs ?? 6 * 60 * 60 * 1000;
    this.requestCount = 0; // HTTP requests actually sent (cache hits excluded); useful in tests and /health
    this.#fetch = fetchImpl;
    this.#now = now;
  }

  /**
   * Road distance matrix for `points` ([{lat, lng}]), in km. matrix[i][j] is the driving distance i → j
   * (OSRM is directional: one-way streets make it asymmetric). Unroutable pairs are Infinity.
   */
  async table(points) {
    if (points.length > this.maxTableLocations) {
      throw new OsrmError(`OSRM table requests are limited to ${this.maxTableLocations} locations (got ${points.length})`, { code: 'TooBig' });
    }
    const url = `${this.baseUrl}/table/v1/${this.profile}/${coords(points)}?annotations=distance`;
    const body = await this.#cachedJson(url);
    if (!Array.isArray(body.distances) || body.distances.length !== points.length) {
      throw new OsrmError('OSRM table response has no distance matrix', { code: body.code });
    }
    const matrix = body.distances.map((row) => row.map((m) => (typeof m === 'number' && Number.isFinite(m) ? m / 1000 : Infinity)));
    return { matrix };
  }

  /**
   * Driving route through `points` in order. Long sequences are split into chunks of at most
   * `maxRouteWaypoints` waypoints (consecutive chunks share their joining waypoint).
   * @returns {{ path: [number, number][], distanceKm: number, durationHours: number, requests: number }}
   */
  async route(points) {
    if (points.length < 2) return { path: points.map((p) => [p.lat, p.lng]), distanceKm: 0, durationHours: 0, requests: 0 };
    const chunks = chunkWaypoints(points, this.maxRouteWaypoints);
    const parts = await Promise.all(
      chunks.map(async (chunk) => {
        const url = `${this.baseUrl}/route/v1/${this.profile}/${coords(chunk)}?overview=full&geometries=geojson&steps=false`;
        const body = await this.#cachedJson(url);
        const route = body.routes?.[0];
        if (!route?.geometry?.coordinates) throw new OsrmError('OSRM route response has no geometry', { code: body.code });
        return route;
      })
    );
    const path = [];
    let distance = 0;
    let duration = 0;
    parts.forEach((route, i) => {
      distance += route.distance;
      duration += route.duration;
      route.geometry.coordinates.forEach(([lng, lat], j) => {
        if (i > 0 && j === 0) return; // joining point already added by the previous chunk
        path.push([round5(lat), round5(lng)]);
      });
    });
    return { path, distanceKm: distance / 1000, durationHours: duration / 3600, requests: chunks.length };
  }

  /** Number of HTTP requests a route through `count` waypoints needs. */
  routeRequestCount(count) {
    return count < 2 ? 0 : Math.ceil((count - 1) / (this.maxRouteWaypoints - 1));
  }

  async #cachedJson(url) {
    const hit = this.#cache.get(url);
    if (hit && hit.expiresAt > this.#now()) {
      this.#cache.delete(url); // refresh LRU position
      this.#cache.set(url, hit);
      return hit.value;
    }
    const value = await this.#throttled(() => this.#getJson(url));
    if (this.cacheSize > 0) {
      this.#cache.set(url, { value, expiresAt: this.#now() + this.cacheTtlMs });
      while (this.#cache.size > this.cacheSize) this.#cache.delete(this.#cache.keys().next().value);
    }
    return value;
  }

  /** Serialises request *starts* so they are at least minIntervalMs apart, process-wide. */
  #throttled(task) {
    const slot = this.#queue.then(async () => {
      const wait = this.#lastStart + this.minIntervalMs - this.#now();
      if (wait > 0) await sleep(wait);
      this.#lastStart = this.#now();
    });
    this.#queue = slot.catch(() => {});
    return slot.then(task);
  }

  async #getJson(url) {
    this.requestCount += 1;
    let response;
    try {
      response = await this.#fetch(url, {
        headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new OsrmError(`OSRM did not answer within ${this.timeoutMs} ms`, { code: 'Timeout' });
      }
      throw new OsrmError(`Could not reach OSRM at ${this.baseUrl} (${error?.cause?.code || error?.message || 'network error'})`, { code: 'Network' });
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      /* non-JSON body, e.g. an HTML error page from a proxy */
    }
    if (response.status === 429) throw new OsrmError('OSRM rate limit reached (HTTP 429); try again in a moment', { status: 429, code: body?.code });
    if (!response.ok || body?.code !== 'Ok') {
      const detail = body?.message || body?.code || `HTTP ${response.status}`;
      throw new OsrmError(`OSRM request failed: ${detail}`, { status: response.status, code: body?.code ?? null });
    }
    return body;
  }
}

/** OSRM wants "lng,lat;lng,lat;…". 6 decimals ≈ 0.1 m, which also keeps cache keys stable. */
function coords(points) {
  return points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
}

export function chunkWaypoints(points, maxPerChunk) {
  const chunks = [];
  for (let start = 0; start < points.length - 1; start += maxPerChunk - 1) {
    chunks.push(points.slice(start, Math.min(points.length, start + maxPerChunk)));
  }
  return chunks;
}

const round5 = (x) => Math.round(x * 1e5) / 1e5;
