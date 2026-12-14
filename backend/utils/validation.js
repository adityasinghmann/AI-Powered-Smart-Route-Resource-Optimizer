import { config } from '../config.js';
import { HttpError } from './httpError.js';

export const DEFAULT_VEHICLES = Object.freeze([
  Object.freeze({ name: 'Van-A', capacity: 12, speedKph: 45, fuelCostPerKm: 0.18 }),
  Object.freeze({ name: 'Van-B', capacity: 8, speedKph: 40, fuelCostPerKm: 0.16 })
]);

export const FACTOR_RANGE = Object.freeze({ min: 0.5, max: 5 });
const OBJECTIVES = ['distance', 'cost'];
const ALGORITHMS = ['local-search', 'aco'];
export const DISTANCE_MODELS = ['straight-line', 'osrm'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Collects every problem in the request (instead of failing on the first) so clients can fix them all at once.
 * Hand-written on purpose: the schema is small and a validation library would be the largest dependency.
 */
class Checker {
  errors = [];
  fail(path, message) {
    if (this.errors.length < 50) this.errors.push({ path, message });
  }
  number(value, path, { min = -Infinity, max = Infinity, required = true, fallback, integer = false, exclusiveMin = false } = {}) {
    if (value === undefined || value === null) {
      if (required) this.fail(path, 'is required');
      return fallback;
    }
    if (!isNum(value)) return this.fail(path, 'must be a finite number'), fallback;
    if (integer && !Number.isInteger(value)) return this.fail(path, 'must be an integer'), fallback;
    if ((exclusiveMin ? value <= min : value < min) || value > max) {
      return this.fail(path, `must be ${exclusiveMin ? '>' : '>='} ${min} and <= ${max}`), fallback;
    }
    return value;
  }
  string(value, path, { required = true, maxLength = 100, fallback } = {}) {
    if (value === undefined || value === null || value === '') {
      if (required) this.fail(path, 'is required');
      return fallback;
    }
    if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
    if (typeof value !== 'string') return this.fail(path, 'must be a string'), fallback;
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > maxLength) return this.fail(path, `must be 1-${maxLength} characters`), fallback;
    return trimmed;
  }
  oneOf(value, path, allowed, fallback) {
    if (value === undefined || value === null) return fallback;
    if (!allowed.includes(value)) return this.fail(path, `must be one of: ${allowed.join(', ')}`), fallback;
    return value;
  }
}

export function validateFactors(body, c = new Checker()) {
  const range = { required: false, fallback: 1, min: FACTOR_RANGE.min, max: FACTOR_RANGE.max };
  return {
    trafficFactor: c.number(body.trafficFactor, 'trafficFactor', range),
    weatherFactor: c.number(body.weatherFactor, 'weatherFactor', range)
  };
}

/** @returns normalised request; throws HttpError(400) listing every problem. */
export function validateOptimizeRequest(body) {
  const c = new Checker();
  if (!isObject(body)) throw new HttpError(400, 'Request body must be a JSON object');
  const { maxLocations, maxVehicles, maxRoads } = config.limits;

  // --- locations
  const locations = [];
  if (!Array.isArray(body.locations)) c.fail('locations', 'must be an array');
  else if (body.locations.length < 2) c.fail('locations', 'needs a depot and at least one stop (>= 2 entries)');
  else if (body.locations.length > maxLocations) c.fail('locations', `at most ${maxLocations} entries are allowed`);
  else {
    const seen = new Set();
    body.locations.forEach((raw, i) => {
      const p = `locations[${i}]`;
      if (!isObject(raw)) return c.fail(p, 'must be an object');
      const id = c.string(raw.id, `${p}.id`, { maxLength: 64 });
      if (id !== undefined) {
        if (seen.has(id)) c.fail(`${p}.id`, `duplicate id "${id}"`);
        seen.add(id);
      }
      locations.push({
        id,
        name: c.string(raw.name, `${p}.name`, { required: false, fallback: id }),
        lat: c.number(raw.lat, `${p}.lat`, { min: -90, max: 90 }),
        lng: c.number(raw.lng, `${p}.lng`, { min: -180, max: 180 }),
        // Missing demand means "one unit" for a stop; the depot's demand is ignored.
        demand: c.number(raw.demand, `${p}.demand`, { required: false, fallback: 1, min: 0, max: 1e6 })
      });
    });
  }

  const depotId = body.depotId === undefined ? locations[0]?.id : c.string(body.depotId, 'depotId', { maxLength: 64 });
  if (locations.length && depotId !== undefined && !locations.some((l) => l.id === depotId)) {
    c.fail('depotId', `"${depotId}" is not one of the location ids`);
  }

  // --- vehicles
  let vehicles = DEFAULT_VEHICLES.map((v) => ({ ...v }));
  if (body.vehicles !== undefined) {
    if (!Array.isArray(body.vehicles) || body.vehicles.length === 0) c.fail('vehicles', 'must be a non-empty array when provided');
    else if (body.vehicles.length > maxVehicles) c.fail('vehicles', `at most ${maxVehicles} vehicles are allowed`);
    else {
      vehicles = body.vehicles.map((raw, i) => {
        const p = `vehicles[${i}]`;
        if (!isObject(raw)) return c.fail(p, 'must be an object'), null;
        return {
          name: c.string(raw.name, `${p}.name`, { required: false, maxLength: 64, fallback: `Vehicle ${i + 1}` }),
          capacity: c.number(raw.capacity, `${p}.capacity`, { min: 0, exclusiveMin: true, max: 1e6 }),
          speedKph: c.number(raw.speedKph, `${p}.speedKph`, { min: 0, exclusiveMin: true, max: 200 }),
          fuelCostPerKm: c.number(raw.fuelCostPerKm, `${p}.fuelCostPerKm`, { required: false, fallback: 0, min: 0, max: 1000 })
        };
      });
    }
  }

  // --- constraints, conditions, options
  const constraints = isObject(body.constraints) ? body.constraints : {};
  if (body.constraints !== undefined && !isObject(body.constraints)) c.fail('constraints', 'must be an object');
  const deadlineHours = c.number(constraints.deadlineHours, 'constraints.deadlineHours', { required: false, fallback: null, min: 0, exclusiveMin: true, max: 168 });
  const serviceMinutes = c.number(constraints.serviceMinutes, 'constraints.serviceMinutes', { required: false, fallback: 0, min: 0, max: 600 });
  const { trafficFactor, weatherFactor } = validateFactors(body, c);

  const options = isObject(body.options) ? body.options : {};
  if (body.options !== undefined && !isObject(body.options)) c.fail('options', 'must be an object');
  const objective = c.oneOf(options.objective, 'options.objective', OBJECTIVES, 'distance');
  const algorithm = c.oneOf(options.algorithm, 'options.algorithm', ALGORITHMS, 'local-search');
  const seed = c.number(options.seed, 'options.seed', { required: false, fallback: 42, integer: true, min: 0, max: 2 ** 32 - 1 });
  // "osrm" = real road distances from the OSRM routing engine; ignored (road-network mode) when `roads` is given.
  const distanceModel = c.oneOf(options.distanceModel, 'options.distanceModel', DISTANCE_MODELS, 'straight-line');

  // --- optional road network
  let roads = null;
  if (body.roads !== undefined && body.roads !== null) {
    if (!Array.isArray(body.roads)) c.fail('roads', 'must be an array');
    else if (body.roads.length > maxRoads) c.fail('roads', `at most ${maxRoads} road segments are allowed`);
    else {
      const ids = new Set(locations.map((l) => l.id));
      roads = body.roads.map((raw, i) => {
        const p = `roads[${i}]`;
        if (!isObject(raw)) return c.fail(p, 'must be an object'), null;
        const from = c.string(raw.from, `${p}.from`, { maxLength: 64 });
        const to = c.string(raw.to, `${p}.to`, { maxLength: 64 });
        if (from !== undefined && !ids.has(from)) c.fail(`${p}.from`, `unknown location id "${from}"`);
        if (to !== undefined && !ids.has(to)) c.fail(`${p}.to`, `unknown location id "${to}"`);
        if (from !== undefined && from === to) c.fail(p, 'from and to must differ');
        const km = c.number(raw.km, `${p}.km`, { required: false, fallback: undefined, min: 0, max: 20000 });
        return { from, to, km };
      });
    }
  }

  if (roads && distanceModel === 'osrm') c.fail('options.distanceModel', '"osrm" cannot be combined with "roads"; omit one of them');

  if (c.errors.length) throw new HttpError(400, 'Invalid optimization request', c.errors);
  for (const loc of locations) if (loc.id === depotId) loc.demand = 0; // the depot is not a delivery

  return { locations, depotId, vehicles, roads, deadlineHours, serviceMinutes, trafficFactor, weatherFactor, objective, algorithm, seed, distanceModel };
}

export function validateSimulationRequest(body) {
  if (!isObject(body)) throw new HttpError(400, 'Request body must be a JSON object');
  const c = new Checker();
  const routeId = c.string(body.routeId, 'routeId', { maxLength: 100 });
  const { trafficFactor, weatherFactor } = validateFactors(body, c);
  if (c.errors.length) throw new HttpError(400, 'Invalid simulation request', c.errors);
  return { routeId, trafficFactor, weatherFactor };
}
