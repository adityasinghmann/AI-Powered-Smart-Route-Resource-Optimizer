import { createRng } from '../../utils/random.js';

/**
 * Single-vehicle routing (a closed TSP tour that starts and ends at the depot).
 *
 * A route is represented as an array of node indices WITHOUT the depot: [s1, s2, ..., sk].
 * Its length is D[depot][s1] + Σ D[si][si+1] + D[sk][depot].
 * All functions assume a symmetric, non-negative matrix (true for straight-line and undirected road graphs).
 */

const EPS = 1e-9;

export function routeLength(route, depot, D) {
  if (route.length === 0) return 0;
  let total = D[depot][route[0]];
  for (let i = 0; i < route.length - 1; i += 1) total += D[route[i]][route[i + 1]];
  return total + D[route[route.length - 1]][depot];
}

/** Greedy construction: always go to the closest unvisited stop. O(k²). */
export function nearestNeighborRoute(stops, depot, D) {
  const remaining = new Set(stops);
  const route = [];
  let current = depot;
  while (remaining.size > 0) {
    let best = -1;
    let bestDist = Infinity;
    for (const s of remaining) {
      if (D[current][s] < bestDist || best === -1) {
        best = s;
        bestDist = D[current][s];
      }
    }
    route.push(best);
    remaining.delete(best);
    current = best;
  }
  return route;
}

/**
 * 2-opt local search: reverse a segment whenever that shortens the tour; repeat until no improving
 * move exists (a "2-opt local optimum") or maxPasses is reached. O(k²) per pass. Mutates nothing.
 */
export function twoOpt(route, depot, D, { maxPasses = 50 } = {}) {
  const k = route.length;
  if (k < 3) return route.slice();
  // Closed tour with the depot at both ends; positions 1..k are movable.
  const t = [depot, ...route, depot];
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let improved = false;
    for (let i = 1; i < k; i += 1) {
      const a = t[i - 1];
      const b = t[i];
      const dab = D[a][b];
      for (let j = i + 1; j <= k; j += 1) {
        const c = t[j];
        const d = t[j + 1];
        const delta = D[a][c] + D[b][d] - dab - D[c][d];
        if (delta < -EPS) {
          reverse(t, i, j);
          improved = true;
          break; // first-improvement: restart scanning from the new edge (a, t[i])
        }
      }
    }
    if (!improved) break;
  }
  return t.slice(1, k + 1);
}

/**
 * Or-opt: move a chain of 1–3 consecutive stops to the best other position in the same route
 * (in either orientation). Complements 2-opt, which cannot relocate a single stop cheaply.
 */
export function orOpt(route, depot, D, { maxPasses = 50 } = {}) {
  let r = route.slice();
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let improved = false;
    for (let len = 1; len <= 3 && !improved; len += 1) {
      for (let i = 0; i + len <= r.length && !improved; i += 1) {
        const prev = i === 0 ? depot : r[i - 1];
        const next = i + len === r.length ? depot : r[i + len];
        const first = r[i];
        const last = r[i + len - 1];
        const removeGain = D[prev][first] + D[last][next] - D[prev][next];
        const rest = [...r.slice(0, i), ...r.slice(i + len)];
        for (let p = 0; p <= rest.length; p += 1) {
          if (p === i) continue; // same place
          const u = p === 0 ? depot : rest[p - 1];
          const v = p === rest.length ? depot : rest[p];
          const forward = D[u][first] + D[last][v] - D[u][v];
          const backward = D[u][last] + D[first][v] - D[u][v];
          const insertCost = Math.min(forward, backward);
          if (insertCost - removeGain < -EPS) {
            const chain = r.slice(i, i + len);
            if (backward < forward) chain.reverse();
            r = [...rest.slice(0, p), ...chain, ...rest.slice(p)];
            improved = true;
            break;
          }
        }
      }
    }
    if (!improved) break;
  }
  return r;
}

/** Alternate 2-opt and or-opt until neither improves (both are monotone, so this terminates). */
export function localSearch(route, depot, D) {
  let best = route.slice();
  let bestLen = routeLength(best, depot, D);
  for (let round = 0; round < 20; round += 1) {
    const candidate = orOpt(twoOpt(best, depot, D), depot, D);
    const len = routeLength(candidate, depot, D);
    if (len < bestLen - EPS) {
      best = candidate;
      bestLen = len;
    } else break;
  }
  return best;
}

/**
 * MAX-MIN Ant System (Stützle & Hoos, 2000) for one closed tour from the depot.
 *
 * - Each ant builds a tour; next node j chosen with probability ∝ τ_ij^α · η_ij^β, η = 1/d.
 * - Pheromone evaporates by (1-ρ); only the iteration-best ant (or global best, every 5th iteration)
 *   deposits 1/L. τ is clamped to [τmin, τmax], which prevents premature stagnation and keeps every
 *   probability strictly positive (no division by zero, no NaN).
 * - Optional 2-opt/or-opt on the iteration-best tour (ACO + local search, "hybrid").
 * - Deterministic for a given seed (unless timeBudgetMs cuts it short). Heuristic: no optimality guarantee.
 *
 * Time: O(iterations · ants · k²). Space: O(k²).
 */
export function antColonyRoute(stops, depot, D, options = {}) {
  const k = stops.length;
  if (k <= 2) {
    const r = stops.slice();
    return { route: r, length: routeLength(r, depot, D), iterations: 0 };
  }
  const {
    iterations = 100,
    ants = Math.min(k, 20),
    alpha = 1,
    beta = 3,
    rho = 0.1,
    patience = 30,
    seed = 42,
    localSearch: useLocalSearch = true,
    timeBudgetMs = Infinity
  } = options;
  const deadline = Date.now() + timeBudgetMs;
  const rng = createRng(seed);

  // Local indexing: 0 = depot, 1..k = stops.
  const nodes = [depot, ...stops];
  const m = k + 1;
  const eta = Array.from({ length: m }, (_, i) =>
    Float64Array.from({ length: m }, (_, j) => (i === j ? 0 : (1 / Math.max(D[nodes[i]][nodes[j]], 1e-3)) ** beta))
  );

  // Initialise with the nearest-neighbour tour (standard MMAS practice) so τmax has a sensible scale.
  let bestRoute = nearestNeighborRoute(stops, depot, D);
  if (useLocalSearch) bestRoute = localSearch(bestRoute, depot, D);
  let bestLen = routeLength(bestRoute, depot, D);
  let tauMax = 1 / (rho * Math.max(bestLen, 1e-9));
  let tauMin = tauMax / (2 * m);
  const tau = Array.from({ length: m }, () => new Float64Array(m).fill(tauMax));

  const weights = new Float64Array(m);
  const visited = new Uint8Array(m);
  const localOf = new Map(nodes.map((node, i) => [node, i]));
  let sinceImprovement = 0;
  let iter = 0;

  for (; iter < iterations && sinceImprovement < patience && Date.now() < deadline; iter += 1) {
    let iterBest = null;
    let iterBestLen = Infinity;

    for (let a = 0; a < ants; a += 1) {
      visited.fill(0);
      visited[0] = 1;
      const tour = [];
      let cur = 0;
      for (let step = 0; step < k; step += 1) {
        let sum = 0;
        for (let j = 1; j < m; j += 1) {
          const w = visited[j] ? 0 : (alpha === 1 ? tau[cur][j] : tau[cur][j] ** alpha) * eta[cur][j];
          weights[j] = w;
          sum += w;
        }
        let next = -1;
        if (sum > 0 && Number.isFinite(sum)) {
          let threshold = rng() * sum;
          for (let j = 1; j < m; j += 1) {
            if (weights[j] === 0) continue;
            next = j;
            threshold -= weights[j];
            if (threshold <= 0) break;
          }
        } else {
          // Degenerate weights (should not happen thanks to τ bounds): fall back to nearest unvisited.
          let bestD = Infinity;
          for (let j = 1; j < m; j += 1) {
            if (!visited[j] && D[nodes[cur]][nodes[j]] <= bestD) {
              bestD = D[nodes[cur]][nodes[j]];
              next = j;
            }
          }
        }
        visited[next] = 1;
        tour.push(nodes[next]);
        cur = next;
      }
      const len = routeLength(tour, depot, D);
      if (len < iterBestLen) {
        iterBestLen = len;
        iterBest = tour;
      }
    }

    if (useLocalSearch) {
      iterBest = localSearch(iterBest, depot, D);
      iterBestLen = routeLength(iterBest, depot, D);
    }
    if (iterBestLen < bestLen - EPS) {
      bestLen = iterBestLen;
      bestRoute = iterBest;
      sinceImprovement = 0;
      tauMax = 1 / (rho * Math.max(bestLen, 1e-9));
      tauMin = tauMax / (2 * m);
    } else {
      sinceImprovement += 1;
    }

    // Evaporation + clamped deposit.
    const depositRoute = iter % 5 === 4 ? bestRoute : iterBest;
    const depositLen = iter % 5 === 4 ? bestLen : iterBestLen;
    for (let i = 0; i < m; i += 1) {
      for (let j = 0; j < m; j += 1) tau[i][j] *= 1 - rho;
    }
    const deposit = 1 / Math.max(depositLen, 1e-9);
    let prev = 0;
    for (const node of [...depositRoute, depot]) {
      const cur = node === depot ? 0 : localOf.get(node);
      tau[prev][cur] += deposit;
      tau[cur][prev] += deposit;
      prev = cur;
    }
    for (let i = 0; i < m; i += 1) {
      for (let j = 0; j < m; j += 1) {
        if (tau[i][j] > tauMax) tau[i][j] = tauMax;
        else if (tau[i][j] < tauMin) tau[i][j] = tauMin;
      }
    }
  }

  return { route: bestRoute, length: bestLen, iterations: iter };
}

function reverse(arr, i, j) {
  while (i < j) {
    [arr[i], arr[j]] = [arr[j], arr[i]];
    i += 1;
    j -= 1;
  }
}
