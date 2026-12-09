import { parentPort, workerData } from 'node:worker_threads';
import { planRoutes } from './optimizerService.js';

// One job per worker: plan, post the result, exit. The parent can terminate() us on timeout.
try {
  parentPort.postMessage({ ok: true, value: planRoutes(workerData.input, workerData.options) });
} catch (error) {
  parentPort.postMessage({ ok: false, error: { message: error.message, stack: error.stack } });
}
