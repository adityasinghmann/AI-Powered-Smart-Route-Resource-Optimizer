import { routeLength, localSearch, antColonyRoute } from './tsp.js';
import { createRng } from '../../utils/random.js';

// Tolerance for fractional demands (0.1 + 0.2 must fit in 0.3).
const CAP_EPS = 1e-9;

/**
 * Capacitated Vehicle Routing Problem with a heterogeneous, limited fleet, one depot, a common
 * delivery deadline (soft) and optional per-stop service time.
 *
 * Pipeline
 *  1. Pre-check: stops unreachable from the depot, or heavier than the largest vehicle, are rejected
 *     with an explicit reason (never silently dropped).
 *  2. Construction — regret-2 cheapest insertion: the stop whose best and second-best insertion
 *     (over all vehicles/positions) differ most is placed first. Phase A treats the deadline as hard;
 *     Phase B places leftovers ignoring it (they are then reported late). A capacity repair step then
 *     tries to make room for leftovers by moving one stop out of the way.
 *  3. Local search to a local optimum: intra-route 2-opt + or-opt, inter-route relocate and swap.
 *  4. Large Neighbourhood Search (ruin & recreate): remove a cluster of nearby stops or a random
 *     sample, re-insert them with noisy regret insertion, local-search, accept by record-to-record
 *     travel and always keep the best plan seen. Seeded RNG and a fixed iteration count ⇒ reproducible
 *     (the wall-clock limit is only a safety cap and is reported when hit).
 *  5. Optional: MAX-MIN ACO (+ local search) re-sequences each final route (routing = 'aco').
 *
 * Solutions are compared lexicographically: (unassigned stops, late stops, weighted cost), where
 * cost = Σ_v w_v · km_v with w_v = 1 (objective "distance") or fuelCostPerKm (objective "cost").
 *
 * Heuristic: produces good feasible plans quickly; no optimality guarantee.
 */
export function solveVrp({
  D,
  depot,
  stops,
  demands,
  vehicles,
  deadlineHours = null,
  serviceHours = 0,
  timeFactor = 1,
  objective = 'distance',
  routing = 'local-search',
  seed = 42,
  lnsIterations = null,
  timeLimitMs = 2000
}) {
  const startedAt = Date.now();
  // In 'aco' mode half of the budget is reserved for the final ACO polish.
  const searchBudgetMs = routing === 'aco' ? timeLimitMs / 2 : timeLimitMs;
  const outOfTime = () => Date.now() - startedAt > searchBudgetMs;
  const overallOutOfTime = () => Date.now() - startedAt > timeLimitMs;
  const rng = createRng(seed);
  const V = vehicles.length;
  const weight = vehicles.map((v) => (objective === 'cost' ? v.fuelCostPerKm + 1e-6 : 1));
  const hoursPerKm = vehicles.map((v) => timeFactor / v.speedKph);
  const capacity = vehicles.map((v) => v.capacity);
  const maxCapacity = Math.max(...capacity);
  const hasDeadline = deadlineHours != null;

  const rejected = [];
  const pending = [];
  for (const s of stops) {
    if (!Number.isFinite(D[depot][s])) rejected.push({ node: s, reason: 'unreachable from depot via the supplied road network' });
    else if (demands[s] > maxCapacity) rejected.push({ node: s, reason: `demand ${demands[s]} exceeds the largest vehicle capacity (${maxCapacity})` });
    else pending.push(s);
  }

  // ---- solution state ---------------------------------------------------------------------
  let routes = vehicles.map(() => []);
  let loads = vehicles.map(() => 0);
  let unplaced = new Set();

  const snapshot = () => ({ routes: routes.map((r) => r.slice()), loads: loads.slice(), unplaced: new Set(unplaced) });
  const restore = (s) => {
    routes = s.routes.map((r) => r.slice());
    loads = s.loads.slice();
    unplaced = new Set(s.unplaced);
  };

  const lateCount = (v, r) => {
    if (!hasDeadline) return 0;
    let clock = 0;
    let prev = depot;
    let late = 0;
    for (const node of r) {
      clock += D[prev][node] * hoursPerKm[v];
      if (clock > deadlineHours + 1e-9) late += 1;
      clock += serviceHours;
      prev = node;
    }
    return late;
  };
  const score = () => {
    let late = 0;
    let cost = 0;
    for (let v = 0; v < V; v += 1) {
      late += lateCount(v, routes[v]);
      cost += weight[v] * routeLength(routes[v], depot, D);
    }
    return { unplaced: unplaced.size, late, cost };
  };
  const isBetter = (a, b) =>
    a.unplaced !== b.unplaced ? a.unplaced < b.unplaced : a.late !== b.late ? a.late < b.late : a.cost < b.cost - 1e-9;

  // ---- construction: regret-2 insertion -------------------------------------------------------
  const bestInsertion = (u, v, enforceDeadline) => {
    if (loads[v] + demands[u] > capacity[v] + CAP_EPS) return null;
    const r = routes[v];
    const k = r.length;
    const dist = enforceDeadline && hasDeadline ? routeLength(r, depot, D) : 0;
    let best = null;
    for (let p = 0; p <= k; p += 1) {
      const prev = p === 0 ? depot : r[p - 1];
      const next = p === k ? depot : r[p];
      const delta = D[prev][u] + D[u][next] - D[prev][next];
      if (enforceDeadline && hasDeadline) {
        // The last stop has the latest arrival, so checking it is sufficient.
        const last = p === k ? u : r[k - 1];
        const lastArrival = (dist + delta - D[last][depot]) * hoursPerKm[v] + k * serviceHours;
        if (lastArrival > deadlineHours + 1e-9) continue;
      }
      const cost = weight[v] * delta;
      if (!best || cost < best.cost - 1e-12) best = { cost, pos: p };
    }
    return best;
  };

  // During LNS, insertion costs get multiplicative noise so recreate explores different packings.
  let noise = 0;
  const bestInsertionNoisy = (u, v, enforceDeadline) => {
    const o = bestInsertion(u, v, enforceDeadline);
    return o && noise > 0 ? { cost: o.cost * (1 + noise * (rng() - 0.5)), pos: o.pos } : o;
  };

  const insertAll = (candidates, enforceDeadline) => {
    const cache = new Map(candidates.map((u) => [u, vehicles.map((_, v) => bestInsertionNoisy(u, v, enforceDeadline))]));
    const leftovers = [];
    while (cache.size > 0) {
      let chosen = null;
      for (const [u, options] of cache) {
        let b1 = null;
        let b2 = Infinity;
        for (let v = 0; v < V; v += 1) {
          const o = options[v];
          if (!o) continue;
          if (!b1 || o.cost < b1.cost) {
            if (b1) b2 = Math.min(b2, b1.cost);
            b1 = { cost: o.cost, pos: o.pos, v };
          } else b2 = Math.min(b2, o.cost);
        }
        if (!b1) continue;
        const regret = Number.isFinite(b2) ? b2 - b1.cost : 1e12 - b1.cost;
        if (!chosen || regret > chosen.regret + 1e-12 || (Math.abs(regret - chosen.regret) <= 1e-12 && demands[u] > demands[chosen.u])) {
          chosen = { u, regret, ...b1 };
        }
      }
      if (!chosen) {
        leftovers.push(...cache.keys());
        break;
      }
      routes[chosen.v].splice(chosen.pos, 0, chosen.u);
      loads[chosen.v] += demands[chosen.u];
      cache.delete(chosen.u);
      for (const [u, options] of cache) options[chosen.v] = bestInsertionNoisy(u, chosen.v, enforceDeadline);
    }
    return leftovers;
  };

  /** Make room for a leftover stop u by moving one stop w from vehicle v to another vehicle b. */
  const repairCapacity = (leftovers) => {
    const still = [];
    for (const u of leftovers) {
      let best = null;
      for (let v = 0; v < V; v += 1) {
        const deficit = loads[v] + demands[u] - capacity[v];
        if (deficit <= 0 || demands[u] > capacity[v]) continue;
        for (let i = 0; i < routes[v].length; i += 1) {
          const w = routes[v][i];
          if (demands[w] < deficit) continue;
          for (let b = 0; b < V; b += 1) {
            if (b === v || loads[b] + demands[w] > capacity[b] + CAP_EPS) continue;
            const cost = weight[v] * demands[w] + b; // prefer moving small stops; deterministic tie-break
            if (!best || cost < best.cost) best = { cost, v, i, w, b };
          }
        }
      }
      if (!best) {
        still.push(u);
        continue;
      }
      routes[best.v].splice(best.i, 1);
      loads[best.v] -= demands[best.w];
      const insW = bestInsertion(best.w, best.b, false);
      routes[best.b].splice(insW.pos, 0, best.w);
      loads[best.b] += demands[best.w];
      const insU = bestInsertion(u, best.v, false);
      routes[best.v].splice(insU.pos, 0, u);
      loads[best.v] += demands[u];
    }
    return still;
  };

  const placeStops = (candidates) => {
    let left = insertAll(candidates, true);
    if (left.length && hasDeadline) left = insertAll(left, false);
    if (left.length) left = repairCapacity(left);
    unplaced = new Set([...unplaced, ...left]);
    // Previously unplaced stops get another chance whenever the solution changes.
  };

  // ---- local search -------------------------------------------------------------------------
  // Only routes changed since the last pass ("dirty") need re-examination: a move between two
  // unchanged routes was already rejected. This keeps LNS iterations cheap on large instances.
  let dirty = new Set(vehicles.map((_, v) => v));
  let touched = new Set();
  const touch = (...vs) => vs.forEach((v) => touched.add(v));
  const pairScore = (a, ra, b, rb) => ({
    late: lateCount(a, ra) + (b === undefined ? 0 : lateCount(b, rb)),
    cost: weight[a] * routeLength(ra, depot, D) + (b === undefined ? 0 : weight[b] * routeLength(rb, depot, D))
  });
  const better2 = (x, y) => x.late < y.late || (x.late === y.late && x.cost < y.cost - 1e-9);

  const intraPass = (useAco = false) => {
    let improved = false;
    for (let v = 0; v < V; v += 1) {
      if (!useAco && !dirty.has(v)) continue;
      const old = routes[v];
      if (old.length < 3) continue;
      const cand = useAco
        ? antColonyRoute(old, depot, D, { seed: seed + v, iterations: 100, patience: 30, timeBudgetMs: Math.max(0, timeLimitMs - (Date.now() - startedAt)) }).route
        : localSearch(old, depot, D);
      if (better2(pairScore(v, cand), pairScore(v, old))) {
        routes[v] = cand;
        touch(v);
        improved = true;
      }
    }
    return improved;
  };

  const relocatePass = () => {
    let improved = false;
    for (let a = 0; a < V; a += 1) {
      for (let i = 0; i < routes[a].length; i += 1) {
        const rA = routes[a];
        const u = rA[i];
        const prevA = i === 0 ? depot : rA[i - 1];
        const nextA = i === rA.length - 1 ? depot : rA[i + 1];
        const saving = weight[a] * (D[prevA][u] + D[u][nextA] - D[prevA][nextA]);
        const newA = [...rA.slice(0, i), ...rA.slice(i + 1)];
        let best = null;
        for (let b = 0; b < V; b += 1) {
          if (b === a || loads[b] + demands[u] > capacity[b] + CAP_EPS) continue;
          if (!dirty.has(a) && !dirty.has(b)) continue;
          const rB = routes[b];
          const before = hasDeadline ? { late: lateCount(a, rA) + lateCount(b, rB) } : null;
          for (let p = 0; p <= rB.length; p += 1) {
            const pb = p === 0 ? depot : rB[p - 1];
            const nb = p === rB.length ? depot : rB[p];
            const gain = saving - weight[b] * (D[pb][u] + D[u][nb] - D[pb][nb]);
            if (!hasDeadline) {
              if (gain > 1e-9 && (!best || gain > best.gain)) best = { b, p, gain };
              continue;
            }
            if (gain <= 1e-9 && before.late === 0) continue; // cannot improve either criterion
            const newB = [...rB.slice(0, p), u, ...rB.slice(p)];
            const late = lateCount(a, newA) + lateCount(b, newB);
            if (better2({ late, cost: -gain }, { late: before.late, cost: 0 }) && (!best || better2({ late, cost: -gain }, { late: best.late, cost: -best.gain }))) {
              best = { b, p, gain, late };
            }
          }
        }
        if (best) {
          routes[a] = newA;
          loads[a] -= demands[u];
          routes[best.b].splice(best.p, 0, u);
          loads[best.b] += demands[u];
          touch(a, best.b);
          improved = true;
          i -= 1;
        }
      }
    }
    return improved;
  };

  const swapPass = () => {
    let improved = false;
    for (let a = 0; a < V; a += 1) {
      for (let b = a + 1; b < V; b += 1) {
        if (!dirty.has(a) && !dirty.has(b)) continue;
        for (let i = 0; i < routes[a].length; i += 1) {
          for (let j = 0; j < routes[b].length; j += 1) {
            const rA = routes[a];
            const rB = routes[b];
            const u = rA[i];
            const w = rB[j];
            if (loads[a] - demands[u] + demands[w] > capacity[a] + CAP_EPS || loads[b] - demands[w] + demands[u] > capacity[b] + CAP_EPS) continue;
            const pa = i === 0 ? depot : rA[i - 1];
            const na = i === rA.length - 1 ? depot : rA[i + 1];
            const pb = j === 0 ? depot : rB[j - 1];
            const nb = j === rB.length - 1 ? depot : rB[j + 1];
            const delta =
              weight[a] * (D[pa][w] + D[w][na] - D[pa][u] - D[u][na]) + weight[b] * (D[pb][u] + D[u][nb] - D[pb][w] - D[w][nb]);
            if (delta >= -1e-9 && (!hasDeadline || lateCount(a, rA) + lateCount(b, rB) === 0)) continue;
            const newA = rA.slice();
            const newB = rB.slice();
            newA[i] = w;
            newB[j] = u;
            if (hasDeadline) {
              const before = lateCount(a, rA) + lateCount(b, rB);
              const after = lateCount(a, newA) + lateCount(b, newB);
              if (!better2({ late: after, cost: delta }, { late: before, cost: 0 })) continue;
            }
            routes[a] = newA;
            routes[b] = newB;
            loads[a] += demands[w] - demands[u];
            loads[b] += demands[u] - demands[w];
            touch(a, b);
            improved = true;
          }
        }
      }
    }
    return improved;
  };

  const descend = (initialDirty) => {
    dirty = new Set(initialDirty);
    for (let round = 0; round < 50 && dirty.size > 0 && !outOfTime(); round += 1) {
      touched = new Set();
      intraPass();
      relocatePass();
      swapPass();
      if (unplaced.size) {
        const retry = [...unplaced];
        unplaced = new Set();
        const beforeRoutes = routes.map((r) => r.length);
        placeStops(retry);
        routes.forEach((r, v) => r.length !== beforeRoutes[v] && touch(v));
      }
      dirty = touched;
    }
  };

  // ---- run ----------------------------------------------------------------------------------
  placeStops(pending);
  descend(vehicles.map((_, v) => v));

  // LNS: ruin q stops (alternating a geographic cluster and a random sample), recreate them with noisy
  // regret insertion, descend, then accept with record-to-record travel: a candidate within
  // threshold T of the current cost is accepted (T shrinks linearly to 0); the best plan seen is kept.
  const placed = () => routes.flat();
  const iterations = lnsIterations ?? 250;
  let lnsDone = 0;
  let lnsAccepted = 0;
  let stoppedBy = 'iterations';
  let current = score();
  let best = { ...current };
  let bestState = snapshot();
  for (; lnsDone < iterations; lnsDone += 1) {
    if (outOfTime()) {
      stoppedBy = 'time-limit';
      break;
    }
    const all = placed();
    if (all.length < 2) break;
    const saved = snapshot();
    const maxQ = Math.max(2, Math.min(20, Math.ceil(0.6 * all.length)));
    const q = 2 + Math.floor(rng() * (maxQ - 1)); // uniform in [2, maxQ]
    let removed;
    if (lnsDone % 2 === 0) {
      const centre = all[Math.floor(rng() * all.length)];
      removed = all
        .map((s) => ({ s, d: D[centre][s] }))
        .sort((x, y) => x.d - y.d || x.s - y.s)
        .slice(0, q)
        .map((x) => x.s);
    } else {
      const pool = all.slice();
      removed = [];
      while (removed.length < q) removed.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
    }
    const removedSet = new Set(removed);
    const changed = new Set();
    for (let v = 0; v < V; v += 1) {
      const kept = routes[v].filter((s) => !removedSet.has(s));
      if (kept.length !== routes[v].length) changed.add(v);
      routes[v] = kept;
      loads[v] = kept.reduce((sum, s) => sum + demands[s], 0);
    }
    const lengthsBefore = routes.map((r) => r.length);
    const toPlace = [...removed, ...unplaced];
    unplaced = new Set();
    noise = 0.3;
    placeStops(toPlace);
    noise = 0;
    routes.forEach((r, v) => r.length !== lengthsBefore[v] && changed.add(v));
    descend(changed);
    const next = score();
    const threshold = 0.03 * (1 - lnsDone / iterations);
    const acceptable =
      isBetter(next, current) ||
      (next.unplaced <= current.unplaced && next.late <= current.late && next.cost <= current.cost * (1 + threshold));
    if (acceptable) {
      current = next;
      lnsAccepted += 1;
      if (isBetter(next, best)) {
        best = { ...next };
        bestState = snapshot();
      }
    } else restore(saved);
  }
  restore(bestState);

  if (routing === 'aco' && !overallOutOfTime()) intraPass(true);

  return {
    routes: routes.map((r, v) => ({ vehicleIndex: v, stops: r.slice(), load: loads[v] })),
    unassigned: [
      ...rejected,
      ...[...unplaced].map((node) => ({ node, reason: 'insufficient fleet capacity for this stop' }))
    ],
    // Reproducible for a seed only if the search was not cut short by the wall-clock cap.
    stats: { lnsIterations: lnsDone, lnsAccepted, stoppedBy, deterministic: stoppedBy !== 'time-limit', elapsedMs: Date.now() - startedAt }
  };
}
