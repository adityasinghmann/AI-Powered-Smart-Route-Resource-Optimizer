import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { OsrmClient, OsrmError, chunkWaypoints } from '../services/osrmClient.js';
import { symmetrize } from '../services/routingService.js';
import { createApp } from '../app.js';
import { config as baseConfig } from '../config.js';
import { haversineKm } from '../utils/geo.js';
import { validateOptimizeRequest } from '../utils/validation.js';

// ---- a fake OSRM server (no network in tests) ------------------------------------------------------------
// Road distance = 1.3 × straight line, plus 100 m extra in the "backwards" direction (one-way streets).
const ROAD_FACTOR = 1.3;
function parseCoords(url) {
  const path = new URL(url).pathname;
  return path.split('/').pop().split(';').map((pair) => {
    const [lng, lat] = pair.split(',').map(Number);
    return { lat, lng };
  });
}
function fakeOsrm({ unroutable = new Set() } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const pts = parseCoords(url);
    if (url.includes('/table/')) {
      const distances = pts.map((a, i) =>
        pts.map((b, j) => {
          if (i === j) return 0;
          if (unroutable.has(i) || unroutable.has(j)) return null;
          return haversineKm(a.lat, a.lng, b.lat, b.lng) * ROAD_FACTOR * 1000 + (i > j ? 100 : 0);
        })
      );
      return Response.json({ code: 'Ok', distances });
    }
    if (url.includes('/route/')) {
      const coordinates = [];
      let distance = 0;
      pts.forEach((p, i) => {
        if (i > 0) {
          const q = pts[i - 1];
          coordinates.push([(p.lng + q.lng) / 2 + 0.001, (p.lat + q.lat) / 2]); // a "bend" in the road
          distance += haversineKm(q.lat, q.lng, p.lat, p.lng) * ROAD_FACTOR * 1000;
        }
        coordinates.push([p.lng, p.lat]);
      });
      return Response.json({ code: 'Ok', routes: [{ distance, duration: distance / 10, geometry: { type: 'LineString', coordinates } }] });
    }
    return Response.json({ code: 'InvalidUrl', message: 'unknown service' }, { status: 400 });
  };
  return { fetchImpl, calls };
}

const clientOptions = (overrides = {}) => ({ ...baseConfig.osrm, baseUrl: 'https://osrm.test', minIntervalMs: 0, ...overrides });
const pts = [
  { lat: 12.9716, lng: 77.5946 },
  { lat: 12.9816, lng: 77.6046 },
  { lat: 12.9616, lng: 77.5846 }
];

// ---- client ------------------------------------------------------------------------------------------------
test('table: metres → km, null → Infinity, identifying User-Agent, lng,lat order', async () => {
  const fake = fakeOsrm({ unroutable: new Set([2]) });
  const client = new OsrmClient(clientOptions(), { fetchImpl: fake.fetchImpl });
  const { matrix } = await client.table(pts);
  const expected = haversineKm(pts[0].lat, pts[0].lng, pts[1].lat, pts[1].lng) * ROAD_FACTOR;
  assert.ok(Math.abs(matrix[0][1] - expected) < 1e-9);
  assert.ok(Math.abs(matrix[1][0] - (expected + 0.1)) < 1e-9);
  assert.equal(matrix[0][2], Infinity);
  assert.match(fake.calls[0].url, /^https:\/\/osrm\.test\/table\/v1\/driving\/77\.594600,12\.971600;/);
  assert.match(fake.calls[0].init.headers['User-Agent'], /SmartRouteOptimizer/);
});

test('results are cached: the same request is sent once', async () => {
  const fake = fakeOsrm();
  const client = new OsrmClient(clientOptions(), { fetchImpl: fake.fetchImpl });
  await client.table(pts);
  await client.table(pts);
  await client.route(pts);
  await client.route(pts);
  assert.equal(fake.calls.length, 2);
  assert.equal(client.requestCount, 2);
});

test('requests are spaced by minIntervalMs', async () => {
  const fake = fakeOsrm();
  const starts = [];
  const client = new OsrmClient(clientOptions({ minIntervalMs: 60, cacheSize: 0 }), {
    fetchImpl: (url, init) => {
      starts.push(performance.now());
      return fake.fetchImpl(url, init);
    }
  });
  await Promise.all([client.table(pts), client.table(pts), client.table(pts)]);
  assert.equal(starts.length, 3);
  assert.ok(starts[1] - starts[0] >= 55 && starts[2] - starts[1] >= 55, `gaps ${starts[1] - starts[0]}, ${starts[2] - starts[1]}`);
});

test('route: long sequences are chunked and stitched without duplicate joins', async () => {
  assert.deepEqual(chunkWaypoints([1, 2, 3, 4, 5], 3), [[1, 2, 3], [3, 4, 5]]);
  assert.deepEqual(chunkWaypoints([1, 2, 3, 4], 3), [[1, 2, 3], [3, 4]]);
  const fake = fakeOsrm();
  const client = new OsrmClient(clientOptions({ maxRouteWaypoints: 3 }), { fetchImpl: fake.fetchImpl });
  const five = [...pts, { lat: 12.95, lng: 77.57 }, pts[0]];
  const res = await client.route(five);
  assert.equal(res.requests, 2);
  assert.equal(client.routeRequestCount(5), 2);
  assert.equal(res.path.length, 5 + 4); // every waypoint once + one bend per leg
  assert.deepEqual(res.path[0], [12.9716, 77.5946]);
  assert.deepEqual(res.path.at(-1), [12.9716, 77.5946]);
  assert.ok(res.distanceKm > 0 && res.durationHours > 0);
});

test('errors become OsrmError: HTTP 429, OSRM error code, network failure, too many locations', async () => {
  const make = (fetchImpl, o) => new OsrmClient(clientOptions(o), { fetchImpl });
  await assert.rejects(make(async () => Response.json({ message: 'Too Many Requests' }, { status: 429 })).table(pts), (e) => e instanceof OsrmError && e.status === 429);
  await assert.rejects(make(async () => Response.json({ code: 'NoTable', message: 'No table found' })).table(pts), /No table found/);
  await assert.rejects(make(async () => { throw new TypeError('fetch failed'); }).table(pts), (e) => e instanceof OsrmError && e.code === 'Network');
  await assert.rejects(make(async () => new Response('<html>bad gateway</html>', { status: 502 })).table(pts), /HTTP 502/);
  await assert.rejects(make(fakeOsrm().fetchImpl, { maxTableLocations: 2 }).table(pts), (e) => e.code === 'TooBig');
});

test('symmetrize: mean of both directions; one-way-only pairs keep the routable direction', () => {
  const m = symmetrize([[0, 2, Infinity], [4, 0, Infinity], [5, Infinity, 0]]);
  assert.deepEqual(m, [[0, 3, 5], [3, 0, Infinity], [5, Infinity, 0]]);
});

test('validation: distanceModel defaults to straight-line; osrm cannot be combined with roads', () => {
  const body = { locations: [{ id: 'A', lat: 0, lng: 0 }, { id: 'B', lat: 0, lng: 0.01 }] };
  assert.equal(validateOptimizeRequest(body).distanceModel, 'straight-line');
  assert.equal(validateOptimizeRequest({ ...body, options: { distanceModel: 'osrm' } }).distanceModel, 'osrm');
  assert.throws(() => validateOptimizeRequest({ ...body, options: { distanceModel: 'google' } }), (e) => e.status === 400);
  assert.throws(
    () => validateOptimizeRequest({ ...body, roads: [{ from: 'A', to: 'B' }], options: { distanceModel: 'osrm' } }),
    (e) => e.details.some((d) => d.path === 'options.distanceModel')
  );
});

// ---- HTTP integration --------------------------------------------------------------------------------------
const makeConfig = (osrm = {}) => ({
  ...baseConfig,
  logRequests: false,
  rateLimit: { ...baseConfig.rateLimit, maxRequests: 1000 },
  osrm: { ...baseConfig.osrm, baseUrl: 'https://osrm.test', minIntervalMs: 0, ...osrm }
});
async function start(config, fetchImpl) {
  const ctx = createApp(config, { fetchImpl });
  const server = http.createServer(ctx.app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    ...ctx,
    base,
    stop: async () => {
      ctx.hub.close();
      await ctx.runner.shutdown();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  };
}
const optimize = (base, body) =>
  fetch(`${base}/optimize-route`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const sample = {
  locations: [
    { id: 'WH', name: 'Warehouse', lat: 12.9716, lng: 77.5946 },
    { id: 'C1', lat: 12.9816, lng: 77.6046, demand: 3 },
    { id: 'C2', lat: 12.9616, lng: 77.5846, demand: 4 },
    { id: 'C3', lat: 12.9516, lng: 77.5746, demand: 2 }
  ],
  vehicles: [{ name: 'Van', capacity: 10, speedKph: 40, fuelCostPerKm: 0.2 }],
  options: { distanceModel: 'osrm' }
};

let fake;
let srv;
before(async () => {
  fake = fakeOsrm();
  srv = await start(makeConfig(), fake.fetchImpl);
});
after(async () => {
  await srv.stop();
});

test('POST /optimize-route with distanceModel "osrm": road distances, road geometry, attribution', async () => {
  const res = await optimize(srv.base, sample);
  assert.equal(res.status, 201);
  const plan = await res.json();
  assert.equal(plan.assumptions.distanceModel, 'osrm');
  assert.equal(plan.assumptions.distanceModelRequested, 'osrm');
  assert.match(plan.assumptions.attribution, /OSRM/);
  const [route] = plan.routes;
  assert.equal(route.pathSource, 'osrm');
  assert.equal(route.path.length, 2 * route.stops.length + 3); // waypoints + one bend per leg
  assert.ok(route.osrmDrivingHours > 0);
  // Reported km come from the (symmetrised) OSRM matrix, so they exceed the straight-line plan by ~30 %.
  const straight = await (await optimize(srv.base, { ...sample, options: {} })).json();
  const ratio = plan.summary.totalDistanceKm / straight.summary.totalDistanceKm;
  assert.ok(ratio > 1.29 && ratio < 1.33, `ratio ${ratio}`);
  assert.equal(straight.assumptions.distanceModel, 'straight-line');
  assert.equal(straight.routes[0].pathSource, undefined);
});

test('what-if simulation works on an OSRM plan', async () => {
  const plan = await (await optimize(srv.base, sample)).json();
  const res = await fetch(`${srv.base}/simulate-traffic`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ routeId: plan.id, trafficFactor: 2 })
  });
  assert.equal(res.status, 200);
  const sim = await res.json();
  assert.ok(sim.routes[0].completionHours > plan.routes[0].completionHours);
});

test('OSRM down: falls back to straight-line and says why; 502 when fallback is disabled', async () => {
  const down = async () => {
    throw new TypeError('fetch failed');
  };
  const s1 = await start(makeConfig(), down);
  try {
    const res = await optimize(s1.base, sample);
    assert.equal(res.status, 201);
    const plan = await res.json();
    assert.equal(plan.assumptions.distanceModel, 'straight-line');
    assert.match(plan.assumptions.routingFallbackReason, /Could not reach OSRM/);
    assert.match(plan.assumptions.distanceNote, /straight-line distances were used/);
  } finally {
    await s1.stop();
  }
  const s2 = await start(makeConfig({ fallbackToStraightLine: false }), down);
  try {
    const res = await optimize(s2.base, sample);
    assert.equal(res.status, 502);
    assert.match((await res.json()).message, /Road routing failed/);
  } finally {
    await s2.stop();
  }
});

test('unroutable stop is reported as unassigned; geometry request budget is respected', async () => {
  const s = await start(makeConfig({ maxGeometryRequests: 1 }), fakeOsrm({ unroutable: new Set([3]) }).fetchImpl);
  try {
    const body = { ...sample, vehicles: [{ name: 'A', capacity: 3, speedKph: 40 }, { name: 'B', capacity: 4, speedKph: 40 }] };
    const plan = await (await optimize(s.base, body)).json();
    assert.deepEqual(plan.unassigned.map((u) => u.id), ['C3']);
    assert.match(plan.unassigned[0].reason, /unreachable/);
    const used = plan.routes.filter((r) => r.stops.length);
    assert.equal(used.length, 2);
    assert.deepEqual(used.map((r) => r.pathSource).sort(), ['osrm', 'straight-line']);
    assert.match(plan.assumptions.geometryNote, /request budget/);
  } finally {
    await s.stop();
  }
});
