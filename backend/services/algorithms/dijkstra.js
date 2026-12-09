import { MinHeap } from './priorityQueue.js';

/**
 * Single-source shortest paths on a graph with NON-NEGATIVE edge weights.
 *
 * @param {Array<Array<{to:number, w:number}>>} adjacency  adjacency list indexed by node 0..n-1
 * @param {number} source
 * @returns {{dist: Float64Array, prev: Int32Array}} dist[v] = Infinity if unreachable; prev[v] = -1 for none
 *
 * Complexity: O((V + E) log V) time with a binary heap and lazy deletion, O(V + E) space.
 */
export function dijkstra(adjacency, source) {
  const n = adjacency.length;
  if (!Number.isInteger(source) || source < 0 || source >= n) {
    throw new RangeError(`source ${source} is not a node index`);
  }
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const settled = new Uint8Array(n);
  const heap = new MinHeap();

  dist[source] = 0;
  heap.push(source, 0);

  while (heap.size > 0) {
    const { item: u, priority: d } = heap.pop();
    if (settled[u]) continue; // stale heap entry
    settled[u] = 1;
    for (const { to, w } of adjacency[u]) {
      if (w < 0) throw new RangeError('Dijkstra requires non-negative edge weights');
      const candidate = d + w;
      if (candidate < dist[to]) {
        dist[to] = candidate;
        prev[to] = u;
        heap.push(to, candidate);
      }
    }
  }
  return { dist, prev };
}

/** Rebuild the node sequence source → target from a `prev` array. Returns [] when unreachable. */
export function reconstructPath(prev, source, target) {
  if (source === target) return [source];
  if (prev[target] === -1) return [];
  const path = [];
  for (let v = target; v !== -1; v = prev[v]) {
    path.push(v);
    if (v === source) break;
  }
  path.reverse();
  return path[0] === source ? path : [];
}
