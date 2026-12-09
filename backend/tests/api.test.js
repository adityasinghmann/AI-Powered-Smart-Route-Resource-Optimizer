import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../app.js';
import { config as baseConfig } from '../config.js';
import { randomLocations } from './helpers/reference.js';

const makeConfig = (overrides = {}) => ({
  ...baseConfig,
  logRequests: false,
  ...overrides,
  optimizer: { ...baseConfig.optimizer, ...(overrides.optimizer || {}) },
  rateLimit: { ...baseConfig.rateLimit, maxRequests: 1000, ...(overrides.rateLimit || {}) },
  sse: { ...baseConfig.sse, ...(overrides.sse || {}) }
});

async function start(overrides) {
  const ctx = createApp(makeConfig(overrides));
  const server = http.createServer(ctx.app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    ctx.hub.close();
    await ctx.runner.shutdown();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  };
  return { ...ctx, base, stop };
}

const post = (base, path, body, raw = false) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ? body : JSON.stringify(body) });

const sample = {
  locations: [
    { id: 'WH', name: 'Warehouse', lat: 12.9716, lng: 77.5946 },
    { id: 'C1', lat: 12.9816, lng: 77.6046, demand: 3 },
    { id: 'C2', lat: 12.9616, lng: 77.5846, demand: 4 },
    { id: 'C3', lat: 12.9516, lng: 77.5746, demand: 2 }
  ],
  vehicles: [{ name: 'Van', capacity: 10, speedKph: 40, fuelCostPerKm: 0.2 }],
  constraints: { deadlineHours: 2 }
};

let srv;
before(async () => {
  srv = await start();
});
after(async () => {
  await srv.stop();
});

test('GET /health and /vehicles; security headers present; no x-powered-by', async () => {
  const res = await fetch(`${srv.base}/health`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'ok');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
  const vehicles = await (await fetch(`${srv.base}/vehicles`)).json();
  assert.ok(Array.isArray(vehicles) && vehicles.length > 0);
});

test('POST /optimize-route: 201 with a complete, consistent plan; GET /routes/:id returns it', async () => {
  const res = await post(srv.base, '/optimize-route', sample);
  assert.equal(res.status, 201);
  const plan = await res.json();
  assert.match(plan.id, /^route-[0-9a-f-]{36}$/);
  assert.equal(res.headers.get('location'), `/routes/${plan.id}`);
  assert.equal(plan.feasible, true);
  assert.equal(plan.summary.stopsServed, 3);
  assert.equal(plan.assumptions.distanceModel, 'straight-line');
  const route = plan.routes[0];
  // Path starts and ends at the depot; every stop appears once.
  assert.deepEqual(route.path[0], [12.9716, 77.5946]);
  assert.deepEqual(route.path.at(-1), [12.9716, 77.5946]);
  assert.deepEqual(route.stops.map((s) => s.id).sort(), ['C1', 'C2', 'C3']);
  // Displayed totals equal the sum of their parts.
  const legSum = route.stops.reduce((s, x) => s + x.legKm, 0);
  assert.ok(Math.abs(route.distanceKm - legSum) > 0, 'distance includes the return leg');
  assert.ok(Math.abs(plan.summary.totalDistanceKm - route.distanceKm) < 1e-6);
  assert.ok(Math.abs(route.fuelCost - route.distanceKm * 0.2) < 0.01);

  const fetched = await fetch(`${srv.base}/routes/${plan.id}`);
  assert.equal(fetched.status, 200);
  assert.deepEqual(await fetched.json(), plan);
});

test('road network mode returns paths through intermediate locations', async () => {
  const body = {
    ...sample,
    roads: [
      { from: 'WH', to: 'C1', km: 2 },
      { from: 'C1', to: 'C2', km: 2 },
      { from: 'C2', to: 'C3', km: 2 }
    ]
  };
  const plan = await (await post(srv.base, '/optimize-route', body)).json();
  assert.equal(plan.assumptions.distanceModel, 'road-network');
  assert.equal(plan.summary.totalDistanceKm, 12); // out and back along the chain
});

test('validation and malformed input produce 4xx JSON errors, never 500', async () => {
  const cases = [
    [{}, 400],
    [{ locations: [] }, 400],
    [{ ...sample, trafficFactor: -1 }, 400],
    [{ ...sample, locations: [...sample.locations, { id: 'C1', lat: 0, lng: 0 }] }, 400]
  ];
  for (const [body, status] of cases) {
    const res = await post(srv.base, '/optimize-route', body);
    assert.equal(res.status, status);
    const json = await res.json();
    assert.equal(json.message, 'Invalid optimization request');
    assert.ok(json.details.length > 0);
  }
  const malformed = await post(srv.base, '/optimize-route', '{"locations": [', true);
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).message, /Malformed JSON/);
  const huge = await post(srv.base, '/optimize-route', JSON.stringify({ pad: 'x'.repeat(300_000) }), true);
  assert.equal(huge.status, 413);
  const missing = await fetch(`${srv.base}/routes/route-does-not-exist`);
  assert.equal(missing.status, 404);
  const unknown = await fetch(`${srv.base}/nope`);
  assert.equal(unknown.status, 404);
});

test('insufficient capacity is reported as infeasible with unassigned stops', async () => {
  const res = await post(srv.base, '/optimize-route', { ...sample, vehicles: [{ capacity: 5, speedKph: 40 }] });
  const plan = await res.json();
  assert.equal(plan.feasible, false);
  assert.ok(plan.unassigned.length >= 1);
  assert.equal(plan.summary.stopsServed + plan.summary.unassignedCount, 3);
});

test('POST /simulate-traffic re-times the stored plan; heavier traffic can break the deadline', async () => {
  const plan = await (await post(srv.base, '/optimize-route', { ...sample, constraints: { deadlineHours: 0.15 } })).json();
  const calm = await (await post(srv.base, '/simulate-traffic', { routeId: plan.id, trafficFactor: 0.5 })).json();
  const jam = await (await post(srv.base, '/simulate-traffic', { routeId: plan.id, trafficFactor: 5, weatherFactor: 2 })).json();
  assert.ok(jam.routes[0].completionHours > calm.routes[0].completionHours * 19.9);
  assert.equal(jam.allDeadlinesMet, false);
  assert.equal((await post(srv.base, '/simulate-traffic', { routeId: 'route-x' })).status, 404);
  assert.equal((await post(srv.base, '/simulate-traffic', { routeId: plan.id, trafficFactor: 99 })).status, 400);
});

test('simulation reports unassigned stops and null deadline status for unused vehicles', async () => {
  const body = {
    ...sample,
    locations: [...sample.locations, { id: 'BIG', lat: 12.97, lng: 77.6, demand: 50 }],
    vehicles: [{ name: 'Van', capacity: 10, speedKph: 40 }, { name: 'Spare', capacity: 10, speedKph: 40 }],
    constraints: { deadlineHours: 5 }
  };
  const plan = await (await post(srv.base, '/optimize-route', body)).json();
  const sim = await (await post(srv.base, '/simulate-traffic', { routeId: plan.id, trafficFactor: 1 })).json();
  assert.equal(sim.unassignedCount, 1);
  assert.equal(sim.feasible, false);
  const unused = sim.routes.find((r) => r.stopCount === 0);
  assert.ok(unused, 'one vehicle is unused');
  assert.equal(unused.deadlineMet, null);
});

test('jobs requested during shutdown get 503, not 500', async () => {
  const s = await start();
  await s.runner.shutdown();
  try {
    const res = await post(s.base, '/optimize-route', sample);
    assert.equal(res.status, 503);
  } finally {
    await s.stop();
  }
});

test('SSE: client receives connected + route-optimized events, and is removed on disconnect', async () => {
  const controller = new AbortController();
  const res = await fetch(`${srv.base}/events`, { signal: controller.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const waitFor = async (needle) => {
    while (!buffer.includes(needle)) buffer += decoder.decode((await reader.read()).value);
  };
  await waitFor('event: connected');
  assert.equal(srv.hub.clientCount, 1);
  await post(srv.base, '/optimize-route', sample);
  await waitFor('event: route-optimized');
  controller.abort();
  for (let i = 0; i < 50 && srv.hub.clientCount > 0; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(srv.hub.clientCount, 0);
});

test('SSE client cap returns 503', async () => {
  const s = await start({ sse: { maxClients: 0, heartbeatMs: 0 } });
  try {
    assert.equal((await fetch(`${s.base}/events`)).status, 503);
  } finally {
    await s.stop();
  }
});

test('rate limiting returns 429 with Retry-After', async () => {
  const s = await start({ rateLimit: { maxRequests: 2, windowMs: 60_000 } });
  try {
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await post(s.base, '/optimize-route', {})).status);
    assert.deepEqual(statuses, [400, 400, 429]);
    const res = await post(s.base, '/optimize-route', {});
    assert.ok(Number(res.headers.get('retry-after')) > 0);
  } finally {
    await s.stop();
  }
});

test('concurrency cap returns 503; job timeout returns 504 and the server stays responsive', async () => {
  const busy = await start({ optimizer: { maxConcurrentJobs: 0 } });
  try {
    const res = await post(busy.base, '/optimize-route', sample);
    assert.equal(res.status, 503);
    assert.ok(res.headers.get('retry-after'));
  } finally {
    await busy.stop();
  }

  const slow = await start({ optimizer: { jobTimeoutMs: 50, searchTimeLimitMs: 60_000 } });
  try {
    const locations = randomLocations(300, 1);
    const big = { locations, vehicles: [{ capacity: 1000, speedKph: 40 }] };
    const res = await post(slow.base, '/optimize-route', big);
    assert.equal(res.status, 504);
    assert.equal((await fetch(`${slow.base}/health`)).status, 200);
    assert.equal(slow.runner.activeJobs, 0, 'worker cleaned up');
  } finally {
    await slow.stop();
  }
});

test('event loop stays responsive while a 300-location job runs in a worker', async () => {
  const locations = randomLocations(300, 2);
  const job = post(srv.base, '/optimize-route', { locations, vehicles: [{ capacity: 200, speedKph: 40 }, { capacity: 200, speedKph: 40 }, { capacity: 200, speedKph: 40 }, { capacity: 200, speedKph: 40 }] });
  await new Promise((r) => setTimeout(r, 30));
  const t0 = performance.now();
  const health = await fetch(`${srv.base}/health`);
  const latency = performance.now() - t0;
  assert.equal(health.status, 200);
  assert.ok(latency < 200, `health took ${latency} ms during optimization`);
  assert.equal((await job).status, 201);
});
