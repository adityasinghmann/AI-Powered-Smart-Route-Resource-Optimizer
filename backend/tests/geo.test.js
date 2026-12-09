import test from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, EARTH_RADIUS_KM } from '../utils/geo.js';
import { buildDistanceMatrix } from '../services/algorithms/distanceMatrix.js';

const close = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} !~ ${b}`);

test('haversine: known reference distances', () => {
  close(haversineKm(0, 0, 0, 1), (2 * Math.PI * EARTH_RADIUS_KM) / 360, 1e-6); // 1° of equator ≈ 111.195 km
  close(haversineKm(51.5074, -0.1278, 48.8566, 2.3522), 343.5, 1.0); // London–Paris ≈ 343.5 km
  close(haversineKm(0, 0, 0, 180), Math.PI * EARTH_RADIUS_KM, 1e-6); // antipodal, no NaN
  assert.equal(haversineKm(10, 20, 10, 20), 0);
  close(haversineKm(10, 179.9, 10, -179.9), haversineKm(10, 0, 10, 0.2), 1e-9); // dateline wrap
});

test('straight-line matrix is symmetric with zero diagonal', () => {
  const locs = [
    { id: 'a', lat: 1, lng: 1 },
    { id: 'b', lat: 1.5, lng: 0.5 },
    { id: 'c', lat: 1, lng: 1 } // duplicate coordinates
  ];
  const { matrix, mode, pathBetween } = buildDistanceMatrix(locs);
  assert.equal(mode, 'straight-line');
  for (let i = 0; i < 3; i += 1) {
    assert.equal(matrix[i][i], 0);
    for (let j = 0; j < 3; j += 1) assert.equal(matrix[i][j], matrix[j][i]);
  }
  assert.equal(matrix[0][2], 0);
  assert.deepEqual(pathBetween(0, 1), [0, 1]);
});

test('road-network matrix: shortest paths via intermediate locations, unreachable = Infinity', () => {
  const locs = ['A', 'B', 'C', 'D'].map((id, i) => ({ id, lat: 0, lng: i * 0.01 }));
  const roads = [
    { from: 'A', to: 'B', km: 2 },
    { from: 'B', to: 'C', km: 3 },
    { from: 'A', to: 'C', km: 10 }
  ];
  const { matrix, mode, pathBetween } = buildDistanceMatrix(locs, roads);
  assert.equal(mode, 'road-network');
  assert.equal(matrix[0][2], 5); // A→B→C beats the direct 10 km road
  assert.deepEqual(pathBetween(0, 2), [0, 1, 2]);
  assert.equal(matrix[0][3], Infinity);
  assert.deepEqual(pathBetween(0, 3), []);
});

test('road segment without km uses the straight-line length of that segment', () => {
  const locs = [{ id: 'A', lat: 0, lng: 0 }, { id: 'B', lat: 0, lng: 1 }];
  const { matrix } = buildDistanceMatrix(locs, [{ from: 'A', to: 'B' }]);
  close(matrix[0][1], haversineKm(0, 0, 0, 1), 1e-9);
});
