import { Worker } from 'node:worker_threads';
import { planRoutes } from './optimizerService.js';
import { HttpError } from '../utils/httpError.js';

const WORKER_URL = new URL('./optimizerWorker.js', import.meta.url);

/**
 * Runs optimization jobs off the main thread so the API (health checks, SSE, other requests) stays
 * responsive. Gives a hard timeout (worker.terminate) and a concurrency cap (extra jobs get HTTP 503).
 */
export class JobRunner {
  #active = new Set();
  #options;
  #shuttingDown = false;

  constructor({ maxConcurrentJobs, jobTimeoutMs, searchTimeLimitMs, useWorkerThreads }) {
    this.#options = { maxConcurrentJobs, jobTimeoutMs, searchTimeLimitMs, useWorkerThreads };
  }

  get activeJobs() {
    return this.#active.size;
  }

  /** Throws the same 503 that run() would, so callers can fail fast before slow work (e.g. OSRM calls). */
  assertCapacity() {
    if (this.#shuttingDown) throw new HttpError(503, 'Server is shutting down, retry shortly', { retryAfterSeconds: 5 });
    if (this.#active.size >= this.#options.maxConcurrentJobs) {
      throw new HttpError(503, 'Optimizer is busy, retry shortly', { retryAfterSeconds: 2 });
    }
  }

  async run(input) {
    const { jobTimeoutMs, searchTimeLimitMs, useWorkerThreads } = this.#options;
    this.assertCapacity();
    if (!useWorkerThreads) return planRoutes(input, { searchTimeLimitMs });

    const worker = new Worker(WORKER_URL, { workerData: { input, options: { searchTimeLimitMs } } });
    this.#active.add(worker);
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new HttpError(504, `Optimization exceeded ${jobTimeoutMs} ms and was stopped`));
          worker.terminate();
        }, jobTimeoutMs);
        worker.once('message', (msg) => {
          clearTimeout(timer);
          if (msg.ok) resolve(msg.value);
          else reject(new Error(`Optimizer failed: ${msg.error.message}`));
        });
        worker.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        worker.once('exit', (code) => {
          clearTimeout(timer);
          if (code !== 0) {
            reject(this.#shuttingDown ? new HttpError(503, 'Server is shutting down, retry shortly', { retryAfterSeconds: 5 }) : new Error(`Optimizer worker exited with code ${code}`));
          }
        });
      });
    } finally {
      this.#active.delete(worker);
      worker.terminate();
    }
  }

  async shutdown() {
    this.#shuttingDown = true;
    await Promise.all([...this.#active].map((w) => w.terminate()));
    this.#active.clear();
  }
}
