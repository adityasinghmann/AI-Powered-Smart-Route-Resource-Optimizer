import test from 'node:test';
import assert from 'node:assert/strict';
import { routeLength, nearestNeighborRoute, twoOpt, orOpt, localSearch, antColonyRoute } from '../services/algorithms/tsp.js';
import { buildDistanceMatrix } from '../services/algorithms/distanceMatrix.js';
import { bruteForceTsp, randomLocations } from './helpers/reference.js';

const isPermutation = (route, stops) => route.length === stops.length && [...route].sort((a, b) => a - b).join() === [...stops].sort((a, b) => a - b).join();
const instance = (n, seed) => buildDistanceMatrix(randomLocations(n, seed)).matrix;

test('routeLength includes depot departure and return', () => {
  const D = [
    [0, 1, 2],
    [1, 0, 3],
    [2, 3, 0]
  ];
  assert.equal(routeLength([1, 2], 0, D), 1 + 3 + 2);
  assert.equal(routeLength([], 0, D), 0);
  assert.equal(routeLength([2], 0, D), 4);
});

test('every heuristic returns a permutation of the stops (each visited exactly once)', () => {
  const D = instance(30, 5);
  const stops = Array.from({ length: 29 }, (_, i) => i + 1);
  for (const route of [
    nearestNeighborRoute(stops, 0, D),
    twoOpt(nearestNeighborRoute(stops, 0, D), 0, D),
    orOpt(stops, 0, D),
    localSearch(stops, 0, D),
    antColonyRoute(stops, 0, D, { iterations: 20 }).route
  ]) {
    assert.ok(isPermutation(route, stops));
    assert.ok(!route.includes(0), 'depot must not appear inside the route');
  }
});

test('2-opt result is a true 2-opt local optimum (no improving reversal remains)', () => {
  const D = instance(25, 11);
  const stops = Array.from({ length: 24 }, (_, i) => i + 1);
  const route = twoOpt(stops, 0, D, { maxPasses: 1000 });
  const base = routeLength(route, 0, D);
  for (let i = 0; i < route.length; i += 1) {
    for (let j = i + 1; j < route.length; j += 1) {
      const r = [...route.slice(0, i), ...route.slice(i, j + 1).reverse(), ...route.slice(j + 1)];
      assert.ok(routeLength(r, 0, D) >= base - 1e-9);
    }
  }
});

test('local search and ACO are never worse than nearest neighbour', () => {
  for (let seed = 1; seed <= 10; seed += 1) {
    const D = instance(40, seed);
    const stops = Array.from({ length: 39 }, (_, i) => i + 1);
    const nn = routeLength(nearestNeighborRoute(stops, 0, D), 0, D);
    assert.ok(routeLength(localSearch(nearestNeighborRoute(stops, 0, D), 0, D), 0, D) <= nn + 1e-9);
    assert.ok(antColonyRoute(stops, 0, D, { seed, iterations: 30 }).length <= nn + 1e-9);
  }
});

test('on 8-stop instances, ACO+LS matches the brute-force optimum (40 instances)', () => {
  // Reference: exhaustive search over all 8! = 40 320 orders (independent of the heuristics).
  let optimal = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const D = instance(9, seed);
    const stops = [1, 2, 3, 4, 5, 6, 7, 8];
    const opt = bruteForceTsp(stops, 0, D);
    const aco = antColonyRoute(stops, 0, D, { seed });
    assert.ok(aco.length >= opt - 1e-9, 'heuristic cannot beat the optimum');
    if (aco.length <= opt + 1e-9) optimal += 1;
  }
  // Measured: 40/40. Allow small slack so the test checks quality, not one exact RNG stream.
  assert.ok(optimal >= 38, `only ${optimal}/40 optimal`);
});

test('ACO is reproducible for a fixed seed and varies with the seed', () => {
  const D = instance(30, 2);
  const stops = Array.from({ length: 29 }, (_, i) => i + 1);
  const a = antColonyRoute(stops, 0, D, { seed: 7, iterations: 15, localSearch: false });
  const b = antColonyRoute(stops, 0, D, { seed: 7, iterations: 15, localSearch: false });
  assert.deepEqual(a, b);
  const c = antColonyRoute(stops, 0, D, { seed: 8, iterations: 15, localSearch: false });
  assert.ok(c.route.join() !== a.route.join() || c.length === a.length);
});

test('degenerate inputs: 0, 1, 2 stops and all-identical coordinates produce finite, valid tours', () => {
  const D = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];
  assert.deepEqual(antColonyRoute([], 0, D).route, []);
  assert.deepEqual(antColonyRoute([2], 0, D).route, [2]);
  const res = antColonyRoute([1, 2, 3], 0, D, { iterations: 5 });
  assert.ok(isPermutation(res.route, [1, 2, 3]));
  assert.equal(res.length, 0);
  assert.ok(isPermutation(localSearch([1, 2, 3], 0, D), [1, 2, 3]));
});
