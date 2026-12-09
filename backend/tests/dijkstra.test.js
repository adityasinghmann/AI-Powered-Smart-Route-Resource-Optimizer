import test from 'node:test';
import assert from 'node:assert/strict';
import { dijkstra, reconstructPath } from '../services/algorithms/dijkstra.js';
import { mulberry } from './helpers/reference.js';

const graph = (n, edges) => {
  const adj = Array.from({ length: n }, () => []);
  for (const [a, b, w] of edges) {
    adj[a].push({ to: b, w });
    adj[b].push({ to: a, w });
  }
  return adj;
};

test('textbook graph: distances and path verified by hand', () => {
  // 0-1 (4), 0-2 (1), 2-1 (2), 1-3 (1), 2-3 (5)  ⇒ 0→2→1→3 = 4
  const adj = graph(4, [[0, 1, 4], [0, 2, 1], [2, 1, 2], [1, 3, 1], [2, 3, 5]]);
  const { dist, prev } = dijkstra(adj, 0);
  assert.deepEqual([...dist], [0, 3, 1, 4]);
  assert.deepEqual(reconstructPath(prev, 0, 3), [0, 2, 1, 3]);
});

test('disconnected graph: unreachable node is Infinity with empty path', () => {
  const adj = graph(4, [[0, 1, 2], [2, 3, 1]]);
  const { dist, prev } = dijkstra(adj, 0);
  assert.equal(dist[3], Infinity);
  assert.deepEqual(reconstructPath(prev, 0, 3), []);
  assert.deepEqual(reconstructPath(prev, 0, 0), [0]);
});

test('zero-weight edges (duplicate coordinates) are handled', () => {
  const adj = graph(3, [[0, 1, 0], [1, 2, 5]]);
  assert.deepEqual([...dijkstra(adj, 0).dist], [0, 0, 5]);
});

test('negative weights and invalid sources are rejected', () => {
  assert.throws(() => dijkstra(graph(2, [[0, 1, -1]]), 0), RangeError);
  assert.throws(() => dijkstra(graph(2, []), 5), RangeError);
});

test('matches Floyd–Warshall on 30 random sparse graphs', () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const r = mulberry(seed);
    const n = 12;
    const edges = [];
    for (let i = 0; i < 20; i += 1) {
      const a = Math.floor(r() * n);
      const b = Math.floor(r() * n);
      if (a !== b) edges.push([a, b, Math.round(r() * 100) / 10]);
    }
    const fw = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : Infinity)));
    for (const [a, b, w] of edges) {
      fw[a][b] = Math.min(fw[a][b], w);
      fw[b][a] = Math.min(fw[b][a], w);
    }
    for (let k = 0; k < n; k += 1)
      for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) fw[i][j] = Math.min(fw[i][j], fw[i][k] + fw[k][j]);
    const adj = graph(n, edges);
    for (let s = 0; s < n; s += 1) {
      const { dist, prev } = dijkstra(adj, s);
      for (let t = 0; t < n; t += 1) {
        assert.ok(Math.abs(dist[t] - fw[s][t]) < 1e-9 || dist[t] === fw[s][t], `seed ${seed} ${s}->${t}`);
        const path = reconstructPath(prev, s, t);
        if (Number.isFinite(dist[t])) {
          // Path length must equal the reported distance.
          let len = 0;
          for (let i = 0; i < path.length - 1; i += 1) {
            len += Math.min(...adj[path[i]].filter((e) => e.to === path[i + 1]).map((e) => e.w));
          }
          assert.ok(Math.abs(len - dist[t]) < 1e-9);
        }
      }
    }
  }
});
