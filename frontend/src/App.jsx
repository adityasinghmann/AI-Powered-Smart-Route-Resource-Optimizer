import { useCallback, useRef, useState } from 'react';
import OptimizerForm from './components/OptimizerForm';
import RouteMap from './components/RouteMap';
import ResultsPanel from './components/ResultsPanel';
import LiveUpdates from './components/LiveUpdates';
import { API_BASE_URL, optimizeRoute, simulateTraffic } from './services/api';
import { useEventStream } from './hooks/useEventStream';

const EVENT_NAMES = ['route-optimized', 'traffic-simulated'];
let eventKey = 0;

function describe(name, data) {
  if (name === 'route-optimized') {
    return `Plan ${data.routeId.slice(6, 14)} computed: ${data.stopsServed}/${data.stopsTotal} stops, ${data.totalDistanceKm} km${data.feasible ? '' : ' (constraints violated)'}`;
  }
  return `Simulated traffic ×${data.trafficFactor}, weather ×${data.weatherFactor} on ${data.routeId.slice(6, 14)}: ${data.allDeadlinesMet ? 'deadlines met' : 'deadline at risk'}`;
}

export default function App() {
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [updates, setUpdates] = useState([]);
  const [simulation, setSimulation] = useState(null);
  const [simulating, setSimulating] = useState(false);
  const abortRef = useRef(null);
  const planIdRef = useRef(null);

  const onEvent = useCallback((name, data) => {
    eventKey += 1;
    setUpdates((prev) => [{ key: eventKey, at: Date.now(), text: describe(name, data) }, ...prev].slice(0, 8));
  }, []);
  const streamStatus = useEventStream(`${API_BASE_URL}/events`, EVENT_NAMES, onEvent);

  const handleOptimize = async (payload) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await optimizeRoute(payload, controller.signal);
      planIdRef.current = result.id;
      setPlan(result);
      setSimulation(null);
    } catch (err) {
      if (err.name !== 'AbortError') setError(err);
    } finally {
      if (abortRef.current === controller) {
        setLoading(false);
        abortRef.current = null;
      }
    }
  };

  const handleSimulate = async (factors) => {
    if (!plan) return;
    setSimulating(true);
    setError(null);
    const routeId = plan.id;
    try {
      const result = await simulateTraffic({ routeId, ...factors });
      // Ignore a late answer for a plan that has since been replaced.
      if (planIdRef.current === routeId) setSimulation(result);
    } catch (err) {
      setError(err);
    } finally {
      setSimulating(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>Smart Route &amp; Resource Optimizer</h1>
        <p className="muted">
          Capacitated multi-vehicle routing with heuristic search (regret insertion, local search, large-neighbourhood
          search, optional ant colony optimization) over real road distances from OSRM.
        </p>
      </header>

      {error && (
        <div className="error-message" role="alert">
          <strong>{error.message}</strong>
          {Array.isArray(error.details) && (
            <ul>
              {error.details.map((d) => (
                <li key={`${d.path}-${d.message}`}>
                  <code>{d.path}</code> {d.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="app-grid">
        <OptimizerForm loading={loading} onOptimize={handleOptimize} onCancel={() => abortRef.current?.abort()} />
        <div className="result-column">
          <RouteMap plan={plan} />
          <ResultsPanel plan={plan} />
          <LiveUpdates
            status={streamStatus}
            updates={updates}
            plan={plan}
            simulation={simulation}
            simulating={simulating || loading}
            onSimulate={handleSimulate}
          />
        </div>
      </div>
    </div>
  );
}
