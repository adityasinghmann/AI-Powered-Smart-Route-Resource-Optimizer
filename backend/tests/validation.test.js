import test from 'node:test';
import assert from 'node:assert/strict';
import { validateOptimizeRequest, validateSimulationRequest } from '../utils/validation.js';
import { HttpError } from '../utils/httpError.js';

const loc = (id, extra = {}) => ({ id, lat: 12.9, lng: 77.6, ...extra });
const ok = { locations: [loc('D'), loc('A', { demand: 2 })] };

const fieldErrors = (body) => {
  try {
    validateOptimizeRequest(body);
  } catch (e) {
    assert.ok(e instanceof HttpError);
    assert.equal(e.status, 400);
    return (e.details || [{ path: '(body)', message: e.message }]).map((d) => d.path);
  }
  assert.fail('expected validation to fail');
};

test('valid minimal request is normalised with documented defaults', () => {
  const v = validateOptimizeRequest(ok);
  assert.equal(v.depotId, 'D');
  assert.equal(v.locations[0].demand, 0, 'depot demand forced to 0');
  assert.equal(v.locations[1].demand, 2);
  assert.equal(v.vehicles.length, 2);
  assert.deepEqual([v.trafficFactor, v.weatherFactor, v.deadlineHours, v.serviceMinutes], [1, 1, null, 0]);
  assert.deepEqual([v.objective, v.algorithm, v.seed, v.roads], ['distance', 'local-search', 42, null]);
});

test('missing demand on a stop defaults to 1 unit, explicit 0 is preserved', () => {
  const v = validateOptimizeRequest({ locations: [loc('D'), loc('A'), loc('B', { demand: 0 })] });
  assert.equal(v.locations[1].demand, 1);
  assert.equal(v.locations[2].demand, 0);
});

test('rejects non-object bodies and empty / oversized location lists', () => {
  assert.deepEqual(fieldErrors(null), ['(body)']);
  assert.deepEqual(fieldErrors([]), ['(body)']);
  assert.deepEqual(fieldErrors({}), ['locations']);
  assert.deepEqual(fieldErrors({ locations: [] }), ['locations']);
  assert.deepEqual(fieldErrors({ locations: [loc('D')] }), ['locations']);
  const many = Array.from({ length: 301 }, (_, i) => loc(`L${i}`));
  assert.deepEqual(fieldErrors({ locations: many }), ['locations']);
});

test('invalid coordinates, duplicate ids and bad demand are all reported together', () => {
  const paths = fieldErrors({
    locations: [loc('D'), { id: 'A', lat: 'x', lng: 200 }, loc('D'), loc('B', { demand: -1 }), { lat: 1, lng: 1 }]
  });
  assert.deepEqual(paths.sort(), ['locations[1].lat', 'locations[1].lng', 'locations[2].id', 'locations[3].demand', 'locations[4].id'].sort());
});

test('NaN / Infinity / strings are not numbers', () => {
  assert.deepEqual(fieldErrors({ ...ok, trafficFactor: 'fast' }), ['trafficFactor']);
  assert.deepEqual(fieldErrors({ locations: [loc('D'), { id: 'A', lat: Infinity, lng: 0 }] }), ['locations[1].lat']);
});

test('traffic and weather factors must be within [0.5, 5] (negative values used to hang the server)', () => {
  assert.deepEqual(fieldErrors({ ...ok, trafficFactor: -1 }), ['trafficFactor']);
  assert.deepEqual(fieldErrors({ ...ok, weatherFactor: 0 }), ['weatherFactor']);
  assert.deepEqual(fieldErrors({ ...ok, trafficFactor: 5.01 }), ['trafficFactor']);
  assert.equal(validateOptimizeRequest({ ...ok, trafficFactor: 0.5, weatherFactor: 5 }).weatherFactor, 5);
});

test('vehicles: capacity and speed must be positive; limits enforced', () => {
  assert.deepEqual(fieldErrors({ ...ok, vehicles: [] }), ['vehicles']);
  assert.deepEqual(fieldErrors({ ...ok, vehicles: [{ capacity: 0, speedKph: 40 }] }), ['vehicles[0].capacity']);
  assert.deepEqual(fieldErrors({ ...ok, vehicles: [{ capacity: 5, speedKph: -3 }] }), ['vehicles[0].speedKph']);
  const fleet = Array.from({ length: 51 }, () => ({ capacity: 1, speedKph: 1 }));
  assert.deepEqual(fieldErrors({ ...ok, vehicles: fleet }), ['vehicles']);
});

test('deadline, options and depotId validation', () => {
  assert.deepEqual(fieldErrors({ ...ok, constraints: { deadlineHours: 0 } }), ['constraints.deadlineHours']);
  assert.deepEqual(fieldErrors({ ...ok, options: { algorithm: 'quantum' } }), ['options.algorithm']);
  assert.deepEqual(fieldErrors({ ...ok, options: { seed: 1.5 } }), ['options.seed']);
  assert.deepEqual(fieldErrors({ ...ok, depotId: 'nope' }), ['depotId']);
  assert.equal(validateOptimizeRequest({ ...ok, depotId: 'A' }).locations[1].demand, 0);
});

test('roads must reference known, distinct locations with non-negative km', () => {
  assert.deepEqual(fieldErrors({ ...ok, roads: [{ from: 'D', to: 'Z' }] }), ['roads[0].to']);
  assert.deepEqual(fieldErrors({ ...ok, roads: [{ from: 'D', to: 'D' }] }), ['roads[0]']);
  assert.deepEqual(fieldErrors({ ...ok, roads: [{ from: 'D', to: 'A', km: -2 }] }), ['roads[0].km']);
  assert.equal(validateOptimizeRequest({ ...ok, roads: [{ from: 'D', to: 'A', km: 3 }] }).roads[0].km, 3);
});

test('simulation request validation', () => {
  assert.throws(() => validateSimulationRequest({ trafficFactor: 2 }), /Invalid simulation request/);
  assert.throws(() => validateSimulationRequest({ routeId: 'x', trafficFactor: -2 }), /Invalid simulation request/);
  assert.deepEqual(validateSimulationRequest({ routeId: 'x', trafficFactor: 2 }), { routeId: 'x', trafficFactor: 2, weatherFactor: 1 });
});
