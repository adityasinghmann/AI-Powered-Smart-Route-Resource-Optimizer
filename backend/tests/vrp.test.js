import test from 'node:test';
import assert from 'node:assert/strict';
import { solveVrp } from '../services/algorithms/vrp.js';
import { routeLength } from '../services/algorithms/tsp.js';
import { buildDistanceMatrix } from '../services/algorithms/distanceMatrix.js';
import { bruteForceVrp, randomLocations } from './helpers/reference.js';

const setup = (n, seed) => {
  const locations = randomLocations(n, seed);
  return {
    D: buildDistanceMatrix(locations).matrix,
    demands: locations.map((l) => l.demand),
    stops: locations.map((_, i) => i).slice(1)
  };
};
const fleet = (...caps) => caps.map((capacity, i) => ({ name: `V${i}`, capacity, speedKph: 40, fuelCostPerKm: 0.2 }));
const totalKm = (res, D) => res.routes.reduce((s, r) => s + routeLength(r.stops, 0, D), 0);

function assertValidPlan(res, { stops, demands }, vehicles) {
  const served = res.routes.flatMap((r) => r.stops);
  const missing = res.unassigned.map((u) => u.node);
  assert.equal(new Set(served).size, served.length, 'a stop is served twice');
  assert.deepEqual([...served, ...missing].sort((a, b) => a - b), [...stops].sort((a, b) => a - b), 'stop lost or invented');
  assert.ok(!served.includes(0), 'depot must not be a delivery');
  for (const r of res.routes) {
    const load = r.stops.reduce((s, x) => s + demands[x], 0);
    assert.equal(load, r.load);
    assert.ok(load <= vehicles[r.vehicleIndex].capacity, 'capacity exceeded');
  }
}

test('100-stop instance: every stop served exactly once, capacities respected', () => {
  const inst = setup(101, 3);
  const vehicles = fleet(40, 40, 35, 35, 30, 30, 30, 30, 25, 25);
  const res = solveVrp({ ...inst, depot: 0, vehicles });
  assertValidPlan(res, inst, vehicles);
  assert.equal(res.unassigned.length, 0);
});

test('insufficient fleet capacity: overflow reported as unassigned, nothing silently dropped', () => {
  const inst = setup(15, 4);
  const vehicles = fleet(5);
  const res = solveVrp({ ...inst, depot: 0, vehicles });
  assertValidPlan(res, inst, vehicles);
  assert.ok(res.unassigned.length > 0);
  assert.ok(res.unassigned.every((u) => typeof u.reason === 'string' && u.reason.length > 0));
  assert.ok(res.routes[0].load <= 5);
});

test('stop heavier than any vehicle is rejected with a specific reason', () => {
  const inst = setup(4, 1);
  inst.demands[2] = 99;
  const res = solveVrp({ ...inst, depot: 0, vehicles: fleet(10, 12) });
  const bad = res.unassigned.find((u) => u.node === 2);
  assert.match(bad.reason, /exceeds the largest vehicle capacity \(12\)/);
});

test('stop unreachable over the road network is reported, others are served', () => {
  const D = [
    [0, 1, Infinity],
    [1, 0, Infinity],
    [Infinity, Infinity, 0]
  ];
  const res = solveVrp({ D, depot: 0, stops: [1, 2], demands: [0, 1, 1], vehicles: fleet(5) });
  assert.deepEqual(res.routes[0].stops, [1]);
  assert.match(res.unassigned[0].reason, /unreachable/);
});

test('exact-fit packing (demand = total capacity) is found', () => {
  // Demands 3,3,5,3,3,3,4 = 24 = 10 + 8 + 6. Brute force proves a feasible packing exists.
  const inst = setup(8, 104);
  const vehicles = fleet(10, 8, 6);
  assert.ok(Number.isFinite(bruteForceVrp(inst.stops, 0, inst.D, inst.demands, [10, 8, 6])));
  const res = solveVrp({ ...inst, depot: 0, vehicles });
  assertValidPlan(res, inst, vehicles);
  assert.equal(res.unassigned.length, 0);
});

test('solution quality vs exhaustive CVRP optimum on 25 tiny instances (7 stops, 3 vehicles)', () => {
  let optimal = 0;
  let gapSum = 0;
  let count = 0;
  for (let seed = 101; seed <= 125; seed += 1) {
    const inst = setup(8, seed);
    const caps = [10, 8, 6];
    const opt = bruteForceVrp(inst.stops, 0, inst.D, inst.demands, caps);
    const res = solveVrp({ ...inst, depot: 0, vehicles: fleet(...caps) });
    if (!Number.isFinite(opt)) {
      assert.ok(res.unassigned.length > 0, 'infeasible instance must report unassigned stops');
      continue;
    }
    assert.equal(res.unassigned.length, 0, `seed ${seed}: feasible instance left stops unassigned`);
    const km = totalKm(res, inst.D);
    assert.ok(km >= opt - 1e-6, 'heuristic cannot beat the proven optimum');
    gapSum += km / opt - 1;
    count += 1;
    if (km <= opt + 1e-6) optimal += 1;
  }
  // Measured on this set: 19 feasible instances, 18 at the proven optimum, mean gap 0.11 %, worst 2.1 %.
  // Thresholds leave slack so the test asserts quality rather than one exact RNG stream.
  assert.equal(count, 19);
  assert.ok(optimal >= 17, `${optimal}/${count} optimal`);
  assert.ok(gapSum / count < 0.01, `mean gap ${(100 * gapSum) / count}%`);
});

test('deterministic for a fixed seed', () => {
  const inst = setup(40, 8);
  const vehicles = fleet(30, 30, 25);
  const a = solveVrp({ ...inst, depot: 0, vehicles, seed: 5 });
  const b = solveVrp({ ...inst, depot: 0, vehicles, seed: 5 });
  assert.deepEqual(a.routes, b.routes);
});

test('deadline: achievable deadline is met; impossible deadline is flagged, not hidden', () => {
  const inst = setup(12, 6);
  const vehicles = fleet(50, 50);
  const lateCount = (res, deadline) => {
    let late = 0;
    for (const r of res.routes) {
      let t = 0;
      let prev = 0;
      for (const s of r.stops) {
        t += inst.D[prev][s] / 40;
        if (t > deadline + 1e-9) late += 1;
        prev = s;
      }
    }
    return late;
  };
  const generous = solveVrp({ ...inst, depot: 0, vehicles, deadlineHours: 24 });
  assert.equal(lateCount(generous, 24), 0);
  const impossible = solveVrp({ ...inst, depot: 0, vehicles, deadlineHours: 0.01 });
  assertValidPlan(impossible, inst, vehicles);
  assert.equal(impossible.unassigned.length, 0, 'late deliveries are still planned and reported, not dropped');
  assert.ok(lateCount(impossible, 0.01) > 0);
});

test('a tighter deadline makes the solver use a second vehicle to stay on time', () => {
  // Two clusters far apart; one vehicle could do both but would arrive late at the second cluster.
  const pts = [
    [0, 0],
    [0.3, 0], [0.3, 0.01],
    [-0.3, 0], [-0.3, 0.01]
  ];
  const locations = pts.map(([lat, lng], i) => ({ id: String(i), lat, lng }));
  const D = buildDistanceMatrix(locations).matrix;
  const vehicles = fleet(10, 10);
  const relaxed = solveVrp({ D, depot: 0, stops: [1, 2, 3, 4], demands: [0, 1, 1, 1, 1], vehicles });
  const tight = solveVrp({ D, depot: 0, stops: [1, 2, 3, 4], demands: [0, 1, 1, 1, 1], vehicles, deadlineHours: 1.2 });
  assert.equal(tight.routes.filter((r) => r.stops.length).length, 2);
  for (const r of tight.routes) {
    let t = 0;
    let prev = 0;
    for (const s of r.stops) {
      t += D[prev][s] / 40;
      prev = s;
      assert.ok(t <= 1.2 + 1e-9);
    }
  }
  assert.ok(relaxed.routes.every((r) => r.stops.length <= 4));
});

test('objective "cost" prefers the cheaper vehicle when both can do the job', () => {
  const inst = setup(6, 9);
  const vehicles = [
    { name: 'pricey', capacity: 100, speedKph: 40, fuelCostPerKm: 1.0 },
    { name: 'cheap', capacity: 100, speedKph: 40, fuelCostPerKm: 0.1 }
  ];
  const res = solveVrp({ ...inst, depot: 0, vehicles, objective: 'cost' });
  assert.equal(res.routes[0].stops.length, 0);
  assert.equal(res.routes[1].stops.length, 5);
});

test('ACO routing mode returns a valid plan no worse than local search alone', () => {
  const inst = setup(30, 12);
  const vehicles = fleet(40, 40);
  const ls = solveVrp({ ...inst, depot: 0, vehicles });
  const aco = solveVrp({ ...inst, depot: 0, vehicles, routing: 'aco' });
  assertValidPlan(aco, inst, vehicles);
  assert.ok(totalKm(aco, inst.D) <= totalKm(ls, inst.D) + 1e-9);
});

test('fractional demands that exactly fill a vehicle fit (0.1 + 0.2 = 0.3)', () => {
  const D = [
    [0, 1, 1],
    [1, 0, 1],
    [1, 1, 0]
  ];
  const res = solveVrp({ D, depot: 0, stops: [1, 2], demands: [0, 0.1, 0.2], vehicles: [{ capacity: 0.3, speedKph: 40, fuelCostPerKm: 0 }] });
  assert.equal(res.unassigned.length, 0);
});

test('stats report whether the run was reproducible (time-limit ⇒ deterministic: false)', () => {
  const inst = setup(40, 8);
  const vehicles = fleet(30, 30, 25);
  assert.equal(solveVrp({ ...inst, depot: 0, vehicles }).stats.deterministic, true);
  const cut = solveVrp({ ...inst, depot: 0, vehicles, timeLimitMs: 0 });
  assert.equal(cut.stats.stoppedBy, 'time-limit');
  assert.equal(cut.stats.deterministic, false);
  assertValidPlan(cut, inst, vehicles); // still a valid plan when cut short
});
