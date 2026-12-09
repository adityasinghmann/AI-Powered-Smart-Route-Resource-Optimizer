import { useState } from 'react';
import { formatHours } from '../lib/format';

const STATUS_LABEL = { connecting: 'Connecting…', connected: 'Live', reconnecting: 'Reconnecting…', closed: 'Disconnected' };

export default function LiveUpdates({ status, updates, plan, simulation, simulating, onSimulate }) {
  const [traffic, setTraffic] = useState('1.5');
  const [weather, setWeather] = useState('1.1');
  const factorError = [traffic, weather].some((v) => !(Number(v) >= 0.5 && Number(v) <= 5));

  return (
    <section className="panel" aria-labelledby="live-heading">
      <div className="panel-header">
        <h2 id="live-heading">What-if: traffic &amp; weather</h2>
        <span className={`status status--${status}`} role="status">{STATUS_LABEL[status]}</span>
      </div>
      <p className="note">
        Simulation only — no live traffic feed is used. Re-computes ETAs and deadline checks for the current plan with new
        travel-time multipliers, keeping its stop order. With a deadline, re-optimizing with these factors may reduce late stops.
      </p>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!factorError) onSimulate({ trafficFactor: Number(traffic), weatherFactor: Number(weather) });
        }}
      >
        <label htmlFor="sim-traffic">Traffic ×</label>
        <input id="sim-traffic" type="number" min="0.5" max="5" step="0.1" value={traffic} onChange={(e) => setTraffic(e.target.value)} />
        <label htmlFor="sim-weather">Weather ×</label>
        <input id="sim-weather" type="number" min="0.5" max="5" step="0.1" value={weather} onChange={(e) => setWeather(e.target.value)} />
        <button type="submit" className="secondary-button" disabled={!plan || simulating || factorError}>
          {simulating ? 'Simulating…' : 'Simulate'}
        </button>
      </form>
      {!plan && <p className="muted">Optimize a plan first.</p>}
      {factorError && <p className="field-error">Factors must be between 0.5 and 5.</p>}

      {simulation && (
        <div className="simulation" aria-live="polite">
          <p>
            <span className={`badge ${simulation.allDeadlinesMet ? 'badge--ok' : 'badge--warn'}`}>
              {simulation.allDeadlinesMet ? 'Deadlines still met' : 'Deadline at risk'}
            </span>{' '}
            at time factor ×{simulation.timeFactor}
          </p>
          {simulation.unassignedCount > 0 && <p className="muted">{simulation.unassignedCount} stop(s) remain unassigned in this plan.</p>}
          <ul>
            {simulation.routes
              .filter((r) => r.stopCount > 0)
              .map((r) => (
                <li key={r.vehicleIndex}>
                  {r.vehicle}: last delivery {formatHours(r.lastDeliveryHours)}, back {formatHours(r.completionHours)}
                  {r.deadlineMet === false ? ` — ${r.lateStopCount} late` : ''}
                </li>
              ))}
          </ul>
        </div>
      )}

      <h3>Event stream</h3>
      {updates.length === 0 ? (
        <p className="muted">No events yet.</p>
      ) : (
        <ul className="event-list">
          {updates.map((u) => (
            <li key={u.key}>
              <span className="muted">{new Date(u.at).toLocaleTimeString()}</span> {u.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
