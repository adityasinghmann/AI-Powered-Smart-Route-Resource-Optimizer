/**
 * Turn a route (sequence of node indices, depot excluded) into the numbers shown to users.
 * This is the single source of truth for distance / time / cost, used by both the solver and the
 * traffic re-evaluation endpoint, so displayed metrics always match what was optimized.
 *
 * `distance(a, b)` returns km between node indices a and b (a matrix lookup, or stored legs).
 *
 * Units: distance km, time hours, speed km/h, fuel cost = currency per km × km.
 * Traffic and weather factors multiply TRAVEL TIME only (they do not change distance or fuel).
 */
export function evaluateRoute({ route, vehicle, depot, distance, demands, timeFactor = 1, serviceHours = 0, deadlineHours = null }) {
  const hoursPerKm = timeFactor / vehicle.speedKph;
  const arrivals = [];
  let distanceKm = 0;
  let clock = 0;
  let prev = depot;
  let load = 0;
  for (const node of route) {
    const leg = distance(prev, node);
    distanceKm += leg;
    clock += leg * hoursPerKm;
    arrivals.push({ node, arrivalHours: clock, legKm: leg });
    clock += serviceHours;
    load += demands[node];
    prev = node;
  }
  const returnLegKm = route.length ? distance(prev, depot) : 0;
  distanceKm += returnLegKm;
  const completionHours = route.length ? clock + returnLegKm * hoursPerKm : 0;
  const lastDeliveryHours = arrivals.length ? arrivals[arrivals.length - 1].arrivalHours : 0;
  const lateStops = deadlineHours == null ? [] : arrivals.filter((a) => a.arrivalHours > deadlineHours + 1e-9);

  return {
    distanceKm,
    returnLegKm,
    lastDeliveryHours,
    completionHours,
    arrivals,
    load,
    utilization: vehicle.capacity > 0 ? load / vehicle.capacity : 0,
    fuelCost: distanceKm * vehicle.fuelCostPerKm,
    deadlineMet: deadlineHours == null ? null : lateStops.length === 0,
    lateStopCount: lateStops.length
  };
}
