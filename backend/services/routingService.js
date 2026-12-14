import { OsrmError } from './osrmClient.js';
import { HttpError } from '../utils/httpError.js';

const round = (x, digits = 3) => (Number.isFinite(x) ? Number(x.toFixed(digits)) : null);

/**
 * Glue between the optimizer and an external road-routing engine (OSRM). Network I/O happens here, on the
 * main thread, so the solver in the worker thread stays a pure function of its input.
 *
 * 1. resolveDistances(): before solving, fetch the OSRM road-distance matrix (one /table request).
 * 2. attachRoadGeometry(): after solving, fetch each used vehicle's road path (one /route request per vehicle,
 *    more for very long routes) so the map follows streets instead of straight lines.
 *
 * When OSRM is unavailable the plan falls back to straight-line distances (unless fallback is disabled) and
 * the response says why, so a flaky public demo server never breaks the app.
 */
export function createRoutingService({ osrm, maxGeometryRequests = 10, fallbackToStraightLine = true }) {
  return {
    get enabled() {
      return Boolean(osrm);
    },

    /** @returns {Promise<{ matrix?: number[][], fallbackReason?: string } | null>} null = OSRM not requested */
    async resolveDistances(input) {
      if (input.distanceModel !== 'osrm') return null;
      try {
        if (!osrm) throw new OsrmError('OSRM routing is disabled on this server (OSRM_ENABLED=false)', { code: 'Disabled' });
        const { matrix } = await osrm.table(input.locations);
        return { matrix: symmetrize(matrix) };
      } catch (error) {
        if (!(error instanceof OsrmError)) throw error;
        if (!fallbackToStraightLine) throw new HttpError(502, `Road routing failed: ${error.message}`);
        return { fallbackReason: error.message };
      }
    },

    /** Replaces each used route's straight-line `path` with the OSRM road geometry. Never throws. */
    async attachRoadGeometry(result) {
      if (!osrm) return;
      const used = result.routes.filter((r) => r.stops.length > 0);
      let budget = maxGeometryRequests;
      const jobs = [];
      let skipped = 0;
      for (const route of used) {
        const points = [result.depot, ...route.stops, result.depot];
        const cost = osrm.routeRequestCount(points.length);
        route.pathSource = 'straight-line';
        if (cost > budget) {
          skipped += 1;
          continue;
        }
        budget -= cost;
        jobs.push(
          osrm.route(points).then(
            ({ path, distanceKm, durationHours }) => {
              route.path = path;
              route.pathSource = 'osrm';
              route.osrmDistanceKm = round(distanceKm);
              route.osrmDrivingHours = round(durationHours);
            },
            (error) => error.message
          )
        );
      }
      const failures = (await Promise.all(jobs)).filter((x) => typeof x === 'string');
      const notes = [];
      if (failures.length) notes.push(`Road geometry unavailable for ${failures.length} route(s): ${failures[0]}`);
      if (skipped) notes.push(`Road geometry skipped for ${skipped} route(s) to stay within the OSRM request budget (${maxGeometryRequests}).`);
      if (notes.length) result.assumptions.geometryNote = `${notes.join(' ')} Those routes are drawn as straight lines.`;
    }
  };
}

/**
 * The solver's 2-opt/or-opt moves assume d(i,j) = d(j,i). OSRM distances are directional (one-way streets), so
 * use the mean of both directions; if only one direction is routable, use that one.
 */
export function symmetrize(matrix) {
  const n = matrix.length;
  const out = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const a = matrix[i][j];
      const b = matrix[j][i];
      const d = Number.isFinite(a) && Number.isFinite(b) ? (a + b) / 2 : Number.isFinite(a) ? a : b;
      out[i][j] = d;
      out[j][i] = d;
    }
  }
  return out;
}
