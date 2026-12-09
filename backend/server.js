import { createApp } from './app.js';
import { config } from './config.js';

const { app, hub, runner } = createApp(config);
const server = app.listen(config.port, () => {
  console.log(`Smart Route Optimizer API listening on http://localhost:${config.port}`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close(() => process.exit(0)); // stop accepting connections first
  hub.close(); // end SSE streams so server.close() can finish
  await runner.shutdown(); // in-flight jobs are answered with 503
  server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
