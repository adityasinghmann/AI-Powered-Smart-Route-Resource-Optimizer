/**
 * Reproducible benchmarks. Run: npm run bench   (add --quick for a fast subset)
 * Fixed seeds, identical instances for every algorithm, median of repeated trials.
 * Distances are straight-line km on synthetic instances (random points in a ~33 km square).
 */
import { buildDistanceMatrix } from '../services/algorithms/distanceMatrix.js';
import { nearestNeighborRoute, twoOpt, localSearch, antColonyRoute, routeLength } from '../services/algorithms/tsp.js';
import { solveVrp } from '../services/algorithms/vrp.js';
import { evaluateRoute } from '../services/algorithms/metrics.js';
import { bruteForceTsp, randomLocations } from '../tests/helpers/reference.js';

const quick = process.argv.includes('--quick');
const SIZES = quick ? [10, 25, 50] : [10, 25, 50, 100, 250];
const SEEDS = quick ? [1] : [1, 2, 3];
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const time = (fn) => {
  const t = performance.now();
  const value = fn();
  return { value, ms: performance.now() - t };
};

// ---------------------------------------------------------------- 1. single-vehicle TSP
console.log('\n## TSP (one vehicle, closed tour from depot) — mean over seeds; gap vs best tour found by any method\n');
console.log('| n | method | time ms (median) | length km | gap % |');
console.log('|---|--------|------------------|-----------|-------|');
for (const n of SIZES) {
  const rows = {};
  for (const seed of SEEDS) {
    const D = buildDistanceMatrix(randomLocations(n, seed)).matrix;
    const stops = Array.from({ length: n - 1 }, (_, i) => i + 1);
    const methods = {
      'nearest neighbour': () => nearestNeighborRoute(stops, 0, D),
      'NN + 2-opt': () => twoOpt(nearestNeighborRoute(stops, 0, D), 0, D),
      'NN + 2-opt + or-opt': () => localSearch(nearestNeighborRoute(stops, 0, D), 0, D),
      'ACO (MMAS) only': () => antColonyRoute(stops, 0, D, { seed, localSearch: false }).route,
      'ACO + local search': () => antColonyRoute(stops, 0, D, { seed }).route
    };
    if (n <= 10) methods['exact (brute force)'] = () => ({ exact: bruteForceTsp(stops, 0, D) });
    const lengths = {};
    for (const [name, fn] of Object.entries(methods)) {
      const { value, ms } = time(fn);
      lengths[name] = value.exact ?? routeLength(value, 0, D);
      (rows[name] ??= { ms: [], len: [], gap: [] }).ms.push(ms);
      rows[name].len.push(lengths[name]);
    }
    const best = Math.min(...Object.values(lengths));
    for (const name of Object.keys(methods)) rows[name].gap.push(100 * (lengths[name] / best - 1));
  }
  for (const [name, r] of Object.entries(rows)) {
    console.log(`| ${n} | ${name} | ${median(r.ms).toFixed(1)} | ${mean(r.len).toFixed(1)} | ${mean(r.gap).toFixed(2)} |`);
  }
}

// ---------------------------------------------------------------- 2. CVRP
/** Naive baseline resembling the original design: one NN giant tour, cut greedily when a vehicle is full. */
function giantTourSplit(D, stops, demands, vehicles) {
  const tour = localSearch(nearestNeighborRoute(stops, 0, D), 0, D);
  const routes = vehicles.map(() => []);
  const loads = vehicles.map(() => 0);
  const unassigned = [];
  let v = 0;
  for (const s of tour) {
    while (v < vehicles.length && loads[v] + demands[s] > vehicles[v].capacity) v += 1;
    if (v >= vehicles.length) unassigned.push(s);
    else {
      routes[v].push(s);
      loads[v] += demands[s];
    }
  }
  return { routes: routes.map((r, i) => ({ vehicleIndex: i, stops: r })), unassigned };
}

function fleetFor(locations) {
  const total = locations.reduce((s, l) => s + l.demand, 0);
  const k = Math.max(2, Math.ceil((total / 40) * 1.15)); // ~15 % spare capacity
  return Array.from({ length: k }, (_, i) => ({
    name: `V${i + 1}`,
    capacity: 40,
    speedKph: i % 2 ? 35 : 45,
    fuelCostPerKm: i % 2 ? 0.25 : 0.18
  }));
}

console.log('\n## CVRP (heterogeneous fleet, capacity 40, ~15 % spare capacity, deadline 8 h, traffic×weather 1.155)\n');
console.log('| n | method | time ms (median) | total km | fuel cost | vehicles used | mean utilisation % | makespan h | unassigned | late stops |');
console.log('|---|--------|------------------|----------|-----------|---------------|--------------------|------------|------------|------------|');
for (const n of SIZES) {
  const rows = {};
  for (const seed of SEEDS) {
    const locations = randomLocations(n, 1000 + seed);
    const D = buildDistanceMatrix(locations).matrix;
    const demands = locations.map((l) => l.demand);
    const stops = Array.from({ length: n - 1 }, (_, i) => i + 1);
    const vehicles = fleetFor(locations);
    const common = { D, depot: 0, stops, demands, vehicles, deadlineHours: 8, timeFactor: 1.155, timeLimitMs: 60_000 };
    const methods = {
      'giant tour + greedy split (baseline)': () => giantTourSplit(D, stops, demands, vehicles),
      'regret insertion only (no LNS)': () => solveVrp({ ...common, lnsIterations: 0 }),
      'regret + local search + LNS (default)': () => solveVrp(common),
      'default + ACO route polish': () => solveVrp({ ...common, routing: 'aco' })
    };
    for (const [name, fn] of Object.entries(methods)) {
      const { value, ms } = time(fn);
      const evals = value.routes.map((r) =>
        evaluateRoute({ route: r.stops, vehicle: vehicles[r.vehicleIndex], depot: 0, distance: (a, b) => D[a][b], demands, timeFactor: 1.155, deadlineHours: 8 })
      );
      const used = evals.filter((e) => e.arrivals.length);
      const row = (rows[name] ??= { ms: [], km: [], fuel: [], used: [], util: [], span: [], un: [], late: [] });
      row.ms.push(ms);
      row.km.push(used.reduce((s, e) => s + e.distanceKm, 0));
      row.fuel.push(used.reduce((s, e) => s + e.fuelCost, 0));
      row.used.push(used.length);
      row.util.push(100 * mean(used.map((e) => e.utilization)));
      row.span.push(Math.max(...used.map((e) => e.completionHours)));
      row.un.push(value.unassigned.length);
      row.late.push(used.reduce((s, e) => s + e.lateStopCount, 0));
    }
  }
  for (const [name, r] of Object.entries(rows)) {
    console.log(
      `| ${n} | ${name} | ${median(r.ms).toFixed(0)} | ${mean(r.km).toFixed(1)} | ${mean(r.fuel).toFixed(2)} | ${mean(r.used).toFixed(1)} | ${mean(r.util).toFixed(0)} | ${mean(r.span).toFixed(2)} | ${mean(r.un).toFixed(1)} | ${mean(r.late).toFixed(1)} |`
    );
  }
}

// ---------------------------------------------------------------- 3. memory
if (global.gc) global.gc();
const before = process.memoryUsage().heapUsed;
const locations = randomLocations(300, 77);
const D = buildDistanceMatrix(locations).matrix;
solveVrp({ D, depot: 0, stops: locations.map((_, i) => i).slice(1), demands: locations.map((l) => l.demand), vehicles: fleetFor(locations) });
console.log(`\nHeap growth after one 300-location solve (incl. 300×300 matrix): ${((process.memoryUsage().heapUsed - before) / 1e6).toFixed(1)} MB; RSS ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
