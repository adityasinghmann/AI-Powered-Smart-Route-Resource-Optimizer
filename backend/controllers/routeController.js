import { randomUUID } from 'node:crypto';
import { validateOptimizeRequest, validateSimulationRequest, DEFAULT_VEHICLES } from '../utils/validation.js';
import { reevaluatePlan } from '../services/optimizerService.js';
import { HttpError } from '../utils/httpError.js';

/** Request handlers. Dependencies are injected so tests can use their own store/hub/runner. */
export function createControllers({ store, hub, runner, routing }) {
  return {
    health(_req, res) {
      res.json({
        status: 'ok',
        service: 'smart-route-optimizer-backend',
        uptimeSeconds: Math.round(process.uptime()),
        activeJobs: runner.activeJobs,
        storedRoutes: store.size,
        eventClients: hub.clientCount,
        osrmEnabled: routing.enabled
      });
    },

    vehicles(_req, res) {
      res.json(DEFAULT_VEHICLES);
    },

    async optimize(req, res) {
      const input = validateOptimizeRequest(req.body);
      runner.assertCapacity();
      // Road distances (if requested) are fetched here, not in the worker: the solver stays pure and offline.
      const roads = await routing.resolveDistances(input);
      const jobInput = roads?.matrix ? { ...input, precomputedMatrix: roads.matrix } : input;
      const { result, internal } = await runner.run(jobInput);
      result.assumptions.distanceModelRequested = input.distanceModel;
      if (roads?.fallbackReason) {
        result.assumptions.routingFallbackReason = roads.fallbackReason;
        result.assumptions.distanceNote = `Road routing (OSRM) was unavailable, so straight-line distances were used: ${roads.fallbackReason}.`;
      }
      if (roads?.matrix) {
        await routing.attachRoadGeometry(result);
        result.assumptions.attribution = 'Routing by OSRM (project-osrm.org) · road data © OpenStreetMap contributors (ODbL)';
      }
      const plan = { id: `route-${randomUUID()}`, generatedAt: new Date().toISOString(), ...result };
      store.set(plan.id, { input, result: plan, internal });
      hub.broadcast('route-optimized', {
        routeId: plan.id,
        generatedAt: plan.generatedAt,
        feasible: plan.feasible,
        totalDistanceKm: plan.summary.totalDistanceKm,
        stopsServed: plan.summary.stopsServed,
        stopsTotal: plan.summary.stopsTotal
      });
      res.status(201).location(`/routes/${plan.id}`).json(plan);
    },

    getRoute(req, res) {
      const stored = store.get(req.params.id);
      if (!stored) throw new HttpError(404, 'Route not found (it may have expired or the server restarted)');
      res.json(stored.result);
    },

    simulateTraffic(req, res) {
      const { routeId, trafficFactor, weatherFactor } = validateSimulationRequest(req.body);
      const stored = store.get(routeId);
      if (!stored) throw new HttpError(404, 'Route not found (it may have expired or the server restarted)');
      const evaluation = reevaluatePlan(stored, { trafficFactor, weatherFactor });
      hub.broadcast('traffic-simulated', {
        routeId,
        trafficFactor,
        weatherFactor,
        allDeadlinesMet: evaluation.allDeadlinesMet,
        timestamp: new Date().toISOString()
      });
      res.json(evaluation);
    }
  };
}
