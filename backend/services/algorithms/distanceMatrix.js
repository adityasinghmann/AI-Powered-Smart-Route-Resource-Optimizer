import { haversineKm } from '../../utils/geo.js';
import { dijkstra, reconstructPath } from './dijkstra.js';

/**
 * Build the n×n travel-distance matrix (km) used by every optimizer.
 *
 * Mode "straight-line" (default): great-circle distance between every pair. The graph is complete and
 * metric, so a shortest-path search would always return the direct edge — no graph search is needed.
 *
 * Mode "road-network": the client supplies undirected road segments between locations. Distances are
 * shortest-path lengths over that sparse graph (one Dijkstra per location ⇒ O(n·(n+E)·log n)).
 * Pairs with no connecting road are Infinity and the solver reports those stops as unreachable.
 *
 * Mode "osrm": a precomputed n×n road-distance matrix from the OSRM routing engine (fetched on the main thread
 * before the solve, see services/routingService.js). Map paths are filled in later from OSRM route geometry.
 *
 * @returns {{ matrix: Float64Array[], mode: string, pathBetween(i:number, j:number): number[] }}
 */
export function buildDistanceMatrix(locations, roads = null, precomputed = null) {
  const n = locations.length;
  if (precomputed) {
    if (precomputed.length !== n || precomputed.some((row) => row.length !== n)) {
      throw new Error(`Precomputed distance matrix must be ${n}×${n}`);
    }
    const matrix = precomputed.map((row, i) => Float64Array.from(row, (d, j) => (i === j ? 0 : d)));
    return { matrix, mode: 'osrm', pathBetween: (i, j) => (i === j ? [i] : [i, j]) };
  }
  if (!roads || roads.length === 0) {
    const matrix = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const d = haversineKm(locations[i].lat, locations[i].lng, locations[j].lat, locations[j].lng);
        matrix[i][j] = d;
        matrix[j][i] = d;
      }
    }
    return { matrix, mode: 'straight-line', pathBetween: (i, j) => (i === j ? [i] : [i, j]) };
  }

  const indexById = new Map(locations.map((loc, i) => [loc.id, i]));
  const adjacency = Array.from({ length: n }, () => []);
  for (const road of roads) {
    const a = indexById.get(road.from);
    const b = indexById.get(road.to);
    const w =
      road.km ?? haversineKm(locations[a].lat, locations[a].lng, locations[b].lat, locations[b].lng);
    adjacency[a].push({ to: b, w });
    adjacency[b].push({ to: a, w });
  }

  const matrix = new Array(n);
  const prevs = new Array(n);
  for (let s = 0; s < n; s += 1) {
    const { dist, prev } = dijkstra(adjacency, s);
    matrix[s] = dist;
    prevs[s] = prev;
  }
  return { matrix, mode: 'road-network', pathBetween: (i, j) => reconstructPath(prevs[i], i, j) };
}
