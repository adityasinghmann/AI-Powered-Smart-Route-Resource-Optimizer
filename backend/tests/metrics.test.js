import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRoute } from '../services/algorithms/metrics.js';

// Line graph: depot 0 — 10 km — stop 1 — 20 km — stop 2; 0↔2 = 30 km.
const D = [
  [0, 10, 30],
  [10, 0, 20],
  [30, 20, 0]
];
const distance = (a, b) => D[a][b];
const vehicle = { capacity: 10, speedKph: 50, fuelCostPerKm: 0.2 };
const demands = [0, 3, 4];

test('distance, ETA, fuel and utilisation computed by hand', () => {
  const m = evaluateRoute({ route: [1, 2], vehicle, depot: 0, distance, demands });
  assert.equal(m.distanceKm, 60); // 10 + 20 + 30 back
  assert.equal(m.returnLegKm, 30);
  assert.equal(m.arrivals[0].arrivalHours, 0.2); // 10 km / 50 km/h
  assert.ok(Math.abs(m.lastDeliveryHours - 0.6) < 1e-12);
  assert.ok(Math.abs(m.completionHours - 1.2) < 1e-12);
  assert.ok(Math.abs(m.fuelCost - 12) < 1e-12);
  assert.equal(m.load, 7);
  assert.equal(m.utilization, 0.7);
  assert.equal(m.deadlineMet, null);
});

test('traffic/weather scale time only — never distance or fuel', () => {
  const base = evaluateRoute({ route: [1, 2], vehicle, depot: 0, distance, demands });
  const slow = evaluateRoute({ route: [1, 2], vehicle, depot: 0, distance, demands, timeFactor: 1.5 });
  assert.equal(slow.distanceKm, base.distanceKm);
  assert.equal(slow.fuelCost, base.fuelCost);
  assert.ok(Math.abs(slow.completionHours - 1.8) < 1e-12);
});

test('service time and deadline accounting', () => {
  const m = evaluateRoute({ route: [1, 2], vehicle, depot: 0, distance, demands, serviceHours: 0.25, deadlineHours: 0.7 });
  // arrive stop1 0.2h, leave 0.45h, arrive stop2 0.85h (> 0.7 ⇒ late), leave 1.1h, back 1.7h
  assert.ok(Math.abs(m.arrivals[1].arrivalHours - 0.85) < 1e-12);
  assert.ok(Math.abs(m.completionHours - 1.7) < 1e-12);
  assert.equal(m.deadlineMet, false);
  assert.equal(m.lateStopCount, 1);
});

test('empty route costs nothing', () => {
  const m = evaluateRoute({ route: [], vehicle, depot: 0, distance, demands, deadlineHours: 1 });
  assert.equal(m.distanceKm, 0);
  assert.equal(m.completionHours, 0);
  assert.equal(m.deadlineMet, true);
});
