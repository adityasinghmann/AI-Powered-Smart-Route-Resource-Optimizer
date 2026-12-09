import { HttpError } from '../utils/httpError.js';

/**
 * Fixed-window, per-client-IP request limiter for expensive endpoints. In-memory, so it is per process;
 * behind a reverse proxy set TRUST_PROXY=true so req.ip is the real client address.
 */
export function rateLimit({ windowMs, maxRequests, now = Date.now }) {
  const hits = new Map(); // ip -> { count, windowStart }
  return (req, res, next) => {
    if (maxRequests === 0) return next(); // disabled
    const t = now();
    if (hits.size > 10_000) {
      for (const [ip, h] of hits) if (t - h.windowStart >= windowMs) hits.delete(ip);
    }
    const key = req.ip || 'unknown';
    let entry = hits.get(key);
    if (!entry || t - entry.windowStart >= windowMs) {
      entry = { count: 0, windowStart: t };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > maxRequests) {
      const retryAfter = Math.ceil((entry.windowStart + windowMs - t) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return next(new HttpError(429, 'Too many requests, slow down', { retryAfterSeconds: retryAfter }));
    }
    return next();
  };
}
