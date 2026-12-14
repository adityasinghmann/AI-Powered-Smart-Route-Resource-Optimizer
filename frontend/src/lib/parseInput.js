import { LIMITS } from './defaults.js';

/**
 * Client-side checks that give instant, specific feedback before calling the API.
 * The backend re-validates everything; this only improves the user experience.
 * @returns {{ payload: object|null, errors: string[] }}
 */
export function buildPayload({ locationsText, vehiclesText, settings }) {
  const errors = [];
  const locations = parseJsonArray(locationsText, 'Locations', errors);
  const vehicles = parseJsonArray(vehiclesText, 'Vehicles', errors);

  if (locations) {
    if (locations.length < 2) errors.push('Locations: add a depot and at least one stop.');
    if (locations.length > LIMITS.maxLocations) errors.push(`Locations: at most ${LIMITS.maxLocations} are allowed.`);
    const ids = new Set();
    locations.forEach((loc, i) => {
      const label = `Location #${i + 1}`;
      if (!loc || typeof loc !== 'object') return errors.push(`${label}: must be an object.`);
      if (loc.id === undefined || loc.id === null || String(loc.id).trim() === '') errors.push(`${label}: "id" is required.`);
      else if (ids.has(String(loc.id))) errors.push(`${label}: duplicate id "${loc.id}".`);
      else ids.add(String(loc.id));
      if (!isNumberIn(loc.lat, -90, 90)) errors.push(`${label}: "lat" must be a number between -90 and 90.`);
      if (!isNumberIn(loc.lng, -180, 180)) errors.push(`${label}: "lng" must be a number between -180 and 180.`);
      if (loc.demand !== undefined && !isNumberIn(loc.demand, 0, 1e6)) errors.push(`${label}: "demand" must be a non-negative number.`);
    });
  }
  if (vehicles) {
    if (vehicles.length === 0) errors.push('Vehicles: add at least one vehicle.');
    if (vehicles.length > LIMITS.maxVehicles) errors.push(`Vehicles: at most ${LIMITS.maxVehicles} are allowed.`);
    vehicles.forEach((v, i) => {
      const label = `Vehicle #${i + 1}`;
      if (!v || typeof v !== 'object') return errors.push(`${label}: must be an object.`);
      if (!isNumberIn(v.capacity, 0, 1e6, true)) errors.push(`${label}: "capacity" must be a positive number.`);
      if (!isNumberIn(v.speedKph, 0, 200, true)) errors.push(`${label}: "speedKph" must be between 0 and 200.`);
      if (v.fuelCostPerKm !== undefined && !isNumberIn(v.fuelCostPerKm, 0, 1000)) errors.push(`${label}: "fuelCostPerKm" must be >= 0.`);
    });
  }

  const deadline = optionalNumber(settings.deadlineHours);
  if (deadline === undefined) errors.push('Deadline: enter a number of hours or leave it empty.');
  else if (deadline !== null && !(deadline > 0 && deadline <= 168)) errors.push('Deadline: must be between 0 and 168 hours.');
  const service = optionalNumber(settings.serviceMinutes);
  if (service === undefined || (service !== null && !(service >= 0 && service <= 600))) errors.push('Service time: must be 0–600 minutes.');
  const traffic = Number(settings.trafficFactor);
  const weather = Number(settings.weatherFactor);
  for (const [name, value] of [['Traffic factor', traffic], ['Weather factor', weather]]) {
    if (!isNumberIn(value, LIMITS.factorMin, LIMITS.factorMax)) errors.push(`${name}: must be between ${LIMITS.factorMin} and ${LIMITS.factorMax}.`);
  }

  if (errors.length) return { payload: null, errors };
  return {
    errors,
    payload: {
      locations,
      vehicles,
      constraints: { ...(deadline !== null ? { deadlineHours: deadline } : {}), serviceMinutes: service ?? 0 },
      trafficFactor: traffic,
      weatherFactor: weather,
      options: { algorithm: settings.algorithm, objective: settings.objective, distanceModel: settings.distanceModel || 'straight-line' }
    }
  };
}

function parseJsonArray(text, label, errors) {
  try {
    const value = JSON.parse(text);
    if (!Array.isArray(value)) {
      errors.push(`${label}: must be a JSON array ([ ... ]).`);
      return null;
    }
    return value;
  } catch (e) {
    errors.push(`${label}: invalid JSON (${e.message}).`);
    return null;
  }
}

function isNumberIn(value, min, max, exclusiveMin = false) {
  return typeof value === 'number' && Number.isFinite(value) && (exclusiveMin ? value > min : value >= min) && value <= max;
}

/** '' → null (not set); numeric string → number; anything else → undefined (invalid). */
function optionalNumber(raw) {
  if (raw === '' || raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}
