import { useState } from 'react';
import { buildPayload } from '../lib/parseInput';
import { defaultSettings, sampleLocations, sampleVehicles } from '../lib/defaults';

const pretty = (value) => JSON.stringify(value, null, 2);

export default function OptimizerForm({ loading, onOptimize, onCancel }) {
  const [locationsText, setLocationsText] = useState(() => pretty(sampleLocations));
  const [vehiclesText, setVehiclesText] = useState(() => pretty(sampleVehicles));
  const [settings, setSettings] = useState(defaultSettings);
  const [errors, setErrors] = useState([]);

  const update = (field) => (event) => setSettings((s) => ({ ...s, [field]: event.target.value }));

  const submit = (event) => {
    event.preventDefault();
    if (loading) return; // guard against double submission (button is also disabled)
    const { payload, errors: problems } = buildPayload({ locationsText, vehiclesText, settings });
    setErrors(problems);
    if (payload) onOptimize(payload);
  };

  const reset = () => {
    setLocationsText(pretty(sampleLocations));
    setVehiclesText(pretty(sampleVehicles));
    setSettings(defaultSettings);
    setErrors([]);
  };

  return (
    <form onSubmit={submit} className="panel form-panel" noValidate aria-describedby={errors.length ? 'form-errors' : undefined}>
      <h2>Optimization inputs</h2>

      <label htmlFor="locations">
        Locations (JSON) <span className="hint">first entry is the depot · demand defaults to 1</span>
      </label>
      <textarea id="locations" className="json-input" spellCheck="false" value={locationsText} onChange={(e) => setLocationsText(e.target.value)} />

      <label htmlFor="vehicles">
        Vehicles (JSON) <span className="hint">capacity · speedKph · fuelCostPerKm</span>
      </label>
      <textarea id="vehicles" className="json-input json-input--short" spellCheck="false" value={vehiclesText} onChange={(e) => setVehiclesText(e.target.value)} />

      <div className="field-grid">
        <Field id="deadline" label="Deadline (h)" hint="empty = none">
          <input id="deadline" type="number" min="0" step="0.25" value={settings.deadlineHours} onChange={update('deadlineHours')} />
        </Field>
        <Field id="service" label="Service time (min/stop)">
          <input id="service" type="number" min="0" step="1" value={settings.serviceMinutes} onChange={update('serviceMinutes')} />
        </Field>
        <Field id="traffic" label="Traffic factor" hint="simulated">
          <input id="traffic" type="number" min="0.5" max="5" step="0.05" value={settings.trafficFactor} onChange={update('trafficFactor')} />
        </Field>
        <Field id="weather" label="Weather factor" hint="simulated">
          <input id="weather" type="number" min="0.5" max="5" step="0.05" value={settings.weatherFactor} onChange={update('weatherFactor')} />
        </Field>
        <Field id="objective" label="Minimise">
          <select id="objective" value={settings.objective} onChange={update('objective')}>
            <option value="distance">Total distance</option>
            <option value="cost">Total fuel cost</option>
          </select>
        </Field>
        <Field id="distanceModel" label="Distances" hint="OSRM = real roads">
          <select id="distanceModel" value={settings.distanceModel} onChange={update('distanceModel')}>
            <option value="osrm">Road network (OSRM, OpenStreetMap)</option>
            <option value="straight-line">Straight-line (offline, instant)</option>
          </select>
        </Field>
        <Field id="algorithm" label="Route sequencing">
          <select id="algorithm" value={settings.algorithm} onChange={update('algorithm')}>
            <option value="local-search">Local search + LNS (default)</option>
            <option value="aco">+ Ant Colony polish (slower)</option>
          </select>
        </Field>
      </div>

      {errors.length > 0 && (
        <div id="form-errors" className="error-message" role="alert">
          <strong>Please fix:</strong>
          <ul>
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="button-row">
        <button type="submit" className="primary-button" disabled={loading} aria-busy={loading}>
          {loading ? (settings.distanceModel === 'osrm' ? 'Routing on roads…' : 'Optimizing…') : 'Optimize routes'}
        </button>
        {loading && (
          <button type="button" className="ghost-button" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="button" className="ghost-button" onClick={reset} disabled={loading}>
          Reset sample
        </button>
      </div>
    </form>
  );
}

function Field({ id, label, hint, children }) {
  return (
    <div className="field">
      <label htmlFor={id}>
        {label} {hint && <span className="hint">{hint}</span>}
      </label>
      {children}
    </div>
  );
}
