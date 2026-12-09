/**
 * Independent reference solvers used ONLY by tests: exhaustive search shares no code with the
 * production heuristics, so agreement is meaningful evidence of correctness/quality.
 */
export function permutations(arr) {
  if (arr.length <= 1) return [arr.slice()];
  const out = [];
  arr.forEach((x, i) => {
    for (const p of permutations([...arr.slice(0, i), ...arr.slice(i + 1)])) out.push([x, ...p]);
  });
  return out;
}

export function closedTourLength(order, depot, D) {
  let total = 0;
  let prev = depot;
  for (const s of order) {
    total += D[prev][s];
    prev = s;
  }
  return total + (order.length ? D[prev][depot] : 0);
}

/** Exact single-vehicle optimum by brute force (k ≤ 8). */
export function bruteForceTsp(stops, depot, D) {
  let best = Infinity;
  for (const p of permutations(stops)) best = Math.min(best, closedTourLength(p, depot, D));
  return best;
}

/** Exact CVRP optimum (total distance) by enumerating stop→vehicle assignments, then exact TSP per vehicle. */
export function bruteForceVrp(stops, depot, D, demands, capacities) {
  const V = capacities.length;
  let best = Infinity;
  const assignment = new Array(stops.length).fill(0);
  const total = V ** stops.length;
  for (let code = 0; code < total; code += 1) {
    let x = code;
    for (let i = 0; i < stops.length; i += 1) {
      assignment[i] = x % V;
      x = Math.floor(x / V);
    }
    const loads = new Array(V).fill(0);
    assignment.forEach((v, i) => (loads[v] += demands[stops[i]]));
    if (loads.some((l, v) => l > capacities[v])) continue;
    let cost = 0;
    for (let v = 0; v < V && cost < best; v += 1) {
      const mine = stops.filter((_, i) => assignment[i] === v);
      cost += mine.length ? bruteForceTsp(mine, depot, D) : 0;
    }
    best = Math.min(best, cost);
  }
  return best;
}

export function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random Euclidean-ish instance in a ~30 km square (lat/lng), depot at index 0. */
export function randomLocations(n, seed) {
  const r = mulberry(seed);
  return Array.from({ length: n }, (_, i) => ({
    id: i === 0 ? 'D' : `S${i}`,
    name: i === 0 ? 'Depot' : `Stop ${i}`,
    lat: 12.9 + r() * 0.27,
    lng: 77.5 + r() * 0.27,
    demand: i === 0 ? 0 : 1 + Math.floor(r() * 5)
  }));
}
