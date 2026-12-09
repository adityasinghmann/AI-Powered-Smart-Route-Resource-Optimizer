import os from 'node:os';

const int = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 0) throw new Error(`Environment variable ${name} must be a non-negative integer`);
  return value;
};

/** All tunables in one place. Every value can be overridden with an environment variable. */
export const config = Object.freeze({
  port: int('PORT', 5000),
  /** Comma-separated list of allowed browser origins, or "*" (safe here: the API uses no cookies/credentials). */
  corsOrigins: (process.env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean),
  trustProxy: process.env.TRUST_PROXY === 'true',
  logRequests: process.env.LOG_REQUESTS !== 'false' && process.env.NODE_ENV !== 'test',
  bodyLimit: process.env.BODY_LIMIT || '256kb',

  limits: Object.freeze({
    maxLocations: int('MAX_LOCATIONS', 300),
    maxVehicles: int('MAX_VEHICLES', 50),
    maxRoads: int('MAX_ROADS', 5000)
  }),

  optimizer: Object.freeze({
    /** Wall-clock budget for local search inside the solver (construction always completes). */
    searchTimeLimitMs: int('SEARCH_TIME_LIMIT_MS', 2000),
    /** Hard kill for a worker job (covers matrix build + solve + serialisation). */
    jobTimeoutMs: int('JOB_TIMEOUT_MS', 15000),
    maxConcurrentJobs: int('MAX_CONCURRENT_JOBS', Math.max(1, Math.min(2, os.availableParallelism?.() ?? 1))),
    useWorkerThreads: process.env.USE_WORKER_THREADS !== 'false'
  }),

  routeStore: Object.freeze({
    maxEntries: int('ROUTE_STORE_MAX', 200),
    ttlMs: int('ROUTE_STORE_TTL_MS', 60 * 60 * 1000)
  }),

  rateLimit: Object.freeze({
    windowMs: int('RATE_LIMIT_WINDOW_MS', 60_000),
    maxRequests: int('RATE_LIMIT_MAX', 30)
  }),

  sse: Object.freeze({
    heartbeatMs: int('SSE_HEARTBEAT_MS', 25_000),
    maxClients: int('SSE_MAX_CLIENTS', 100)
  })
});
