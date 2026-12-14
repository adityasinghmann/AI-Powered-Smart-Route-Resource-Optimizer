import { buildDistanceMatrix } from './algorithms/distanceMatrix.js';
import { solveVrp } from './algorithms/vrp.js';
import { evaluateRoute } from './algorithms/metrics.js';

const DISTANCE_NOTES = {
  'straight-line': 'Distances are great-circle (straight-line) estimates, not road distances.',
  'road-network': 'Distances are shortest paths over the supplied road segments.',
  osrm:
    'Distances are OpenStreetMap driving distances from the OSRM routing engine (mean of both directions). ' +
    "Travel times still use each vehicle's speed."
};

const round = (x, digits = 3) => (Number.isFinite(x) ? Number(x.toFixed(digits)) : null);

/**
 * Pure planning function: validated input → plan. No I/O, no globals; runs inside a worker thread.
 * Returns { result, internal } where `internal` holds per-leg distances needed to re-time the plan later
 * (e.g. under new traffic conditions) without rebuilding the distance matrix.
 */
export function planRoutes(input, { searchTimeLimitMs = 2000 } = {}) {
  const { locations, depotId, vehicles, roads, deadlineHours, serviceMinutes, objective, algorithm, seed } = input;
  const timeFactor = input.trafficFactor * input.weatherFactor;
  const serviceHours = serviceMinutes / 60;
  const depot = locations.findIndex((l) => l.id === depotId);
  const demands = locations.map((l, i) => (i === depot ? 0 : l.demand));
  const stops = locations.map((_, i) => i).filter((i) => i !== depot);

  const { matrix, mode, pathBetween } = buildDistanceMatrix(locations, roads, input.precomputedMatrix ?? null);
  const solution = solveVrp({
    D: matrix,
    depot,
    stops,
    demands,
    vehicles,
    deadlineHours,
    serviceHours,
    timeFactor,
    objective,
    routing: algorithm,
    seed,
    timeLimitMs: searchTimeLimitMs
  });

  const distance = (a, b) => matrix[a][b];
  const internal = { depot, demands, routes: [] };
  const routes = solution.routes.map(({ vehicleIndex, stops: nodes }) => {
    const vehicle = vehicles[vehicleIndex];
    const metrics = evaluateRoute({ route: nodes, vehicle, depot, distance, demands, timeFactor, serviceHours, deadlineHours });
    internal.routes.push({ vehicleIndex, nodes, legs: legTable(nodes, depot, distance) });
    return formatRoute({ vehicle, nodes, metrics, locations, depot, pathBetween, deadlineHours });
  });

  const unassigned = solution.unassigned.map(({ node, reason }) => ({ ...pick(locations[node]), reason }));
  const result = {
    feasible: unassigned.length === 0 && routes.every((r) => r.deadlineMet !== false),
    summary: summarize(routes, unassigned, stops.length),
    depot: pick(locations[depot]),
    routes,
    unassigned,
    assumptions: {
      distanceModel: mode,
      distanceNote: DISTANCE_NOTES[mode],
      trafficFactor: input.trafficFactor,
      weatherFactor: input.weatherFactor,
      timeFactor: round(timeFactor, 4),
      conditionsNote: 'Traffic and weather factors are user-supplied/simulated multipliers on travel time only.',
      deadlineHours,
      serviceMinutes,
      objective,
      algorithm,
      seed
    },
    solver: solution.stats
  };
  return { result, internal };
}

/**
 * Re-time an existing plan under new traffic/weather factors, keeping its stop order ("what happens to the
 * current plan if traffic gets worse?"). Without a deadline a uniform time multiplier cannot change the
 * distance-optimal order; WITH a deadline it can (the solver minimises late stops first), so the response
 * says that re-optimising may reduce lateness. Re-optimise by calling /optimize-route with the new factors.
 */
export function reevaluatePlan(stored, { trafficFactor, weatherFactor }) {
  const { input, internal } = stored;
  const timeFactor = trafficFactor * weatherFactor;
  const serviceHours = input.serviceMinutes / 60;
  const routes = internal.routes.map(({ vehicleIndex, nodes, legs }) => {
    const vehicle = input.vehicles[vehicleIndex];
    const metrics = evaluateRoute({
      route: nodes,
      vehicle,
      depot: internal.depot,
      distance: (a, b) => legs[`${a}>${b}`],
      demands: internal.demands,
      timeFactor,
      serviceHours,
      deadlineHours: input.deadlineHours
    });
    return {
      vehicle: vehicle.name,
      vehicleIndex,
      stopCount: nodes.length,
      lastDeliveryHours: round(metrics.lastDeliveryHours),
      completionHours: round(metrics.completionHours),
      deadlineMet: nodes.length === 0 ? null : metrics.deadlineMet,
      lateStopCount: metrics.lateStopCount
    };
  });
  const unassignedCount = stored.result.unassigned.length;
  const allDeadlinesMet = routes.every((r) => r.deadlineMet !== false);
  return {
    routeId: stored.result.id,
    trafficFactor,
    weatherFactor,
    timeFactor: round(timeFactor, 4),
    deadlineHours: input.deadlineHours,
    allDeadlinesMet,
    unassignedCount,
    feasible: allDeadlinesMet && unassignedCount === 0,
    routes,
    note:
      'Simulated conditions: ETAs re-computed for the stored plan with its stop order unchanged (service time is not scaled). ' +
      'With a deadline, re-optimising under these factors may reduce late stops.'
  };
}

function legTable(nodes, depot, distance) {
  const legs = {};
  let prev = depot;
  for (const n of [...nodes, depot]) {
    legs[`${prev}>${n}`] = distance(prev, n);
    prev = n;
  }
  return legs;
}

function pick(loc) {
  return { id: loc.id, name: loc.name, lat: loc.lat, lng: loc.lng, demand: loc.demand };
}

function formatRoute({ vehicle, nodes, metrics, locations, depot, pathBetween, deadlineHours }) {
  const sequence = [depot, ...nodes, depot];
  const path = [];
  if (nodes.length > 0) {
    for (let i = 0; i < sequence.length - 1; i += 1) {
      const segment = pathBetween(sequence[i], sequence[i + 1]);
      for (let j = i === 0 ? 0 : 1; j < segment.length; j += 1) {
        const loc = locations[segment[j]];
        path.push([loc.lat, loc.lng]);
      }
    }
  }
  return {
    vehicle,
    stops: metrics.arrivals.map(({ node, arrivalHours, legKm }, i) => ({
      sequence: i + 1,
      ...pick(locations[node]),
      legKm: round(legKm),
      arrivalHours: round(arrivalHours),
      late: deadlineHours != null && arrivalHours > deadlineHours + 1e-9
    })),
    distanceKm: round(metrics.distanceKm),
    lastDeliveryHours: round(metrics.lastDeliveryHours),
    completionHours: round(metrics.completionHours),
    fuelCost: round(metrics.fuelCost, 2),
    load: metrics.load,
    utilization: round(metrics.utilization, 4),
    deadlineMet: nodes.length === 0 ? null : metrics.deadlineMet,
    lateStopCount: metrics.lateStopCount,
    path
  };
}

function summarize(routes, unassigned, totalStops) {
  const used = routes.filter((r) => r.stops.length > 0);
  return {
    totalDistanceKm: round(used.reduce((s, r) => s + r.distanceKm, 0)),
    totalFuelCost: round(used.reduce((s, r) => s + r.fuelCost, 0), 2),
    vehiclesUsed: used.length,
    vehiclesAvailable: routes.length,
    stopsTotal: totalStops,
    stopsServed: used.reduce((s, r) => s + r.stops.length, 0),
    unassignedCount: unassigned.length,
    lateStopCount: used.reduce((s, r) => s + r.lateStopCount, 0),
    makespanHours: round(Math.max(0, ...used.map((r) => r.completionHours)))
  };
}
