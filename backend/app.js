import express from 'express';
import { config as defaultConfig } from './config.js';
import { createControllers } from './controllers/routeController.js';
import { RouteStore } from './services/routeStore.js';
import { JobRunner } from './services/jobRunner.js';
import { EventHub } from './utils/events.js';
import { cors, securityHeaders } from './middlewares/security.js';
import { rateLimit } from './middlewares/rateLimit.js';
import { errorHandler, notFound } from './middlewares/errorHandler.js';

/** Builds the Express app without listening, so tests can drive it on an ephemeral port. */
export function createApp(config = defaultConfig) {
  const store = new RouteStore(config.routeStore);
  const hub = new EventHub(config.sse);
  const runner = new JobRunner(config.optimizer);
  const c = createControllers({ store, hub, runner });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  if (config.logRequests) app.use(requestLogger);
  app.use(securityHeaders);
  app.use(cors(config.corsOrigins));
  // Rate limit runs before JSON parsing so throttled clients cannot make the server parse bodies.
  const limiter = rateLimit(config.rateLimit);
  const json = express.json({ limit: config.bodyLimit });
  app.get('/health', c.health);
  app.get('/vehicles', c.vehicles);
  app.get('/events', hub.open);
  app.post('/optimize-route', limiter, json, c.optimize);
  app.get('/routes/:id', c.getRoute);
  app.post('/simulate-traffic', limiter, json, c.simulateTraffic);

  app.use(notFound);
  app.use(errorHandler);

  return { app, store, hub, runner };
}

function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(`${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(1)}ms`);
  });
  next();
}
