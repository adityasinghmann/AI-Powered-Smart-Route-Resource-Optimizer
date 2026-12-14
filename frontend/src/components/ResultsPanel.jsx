import { formatHours, formatKm, formatMoney, formatPercent, vehicleColor } from '../lib/format';

export default function ResultsPanel({ plan }) {
  if (!plan) {
    return (
      <section className="panel" aria-labelledby="results-heading">
        <h2 id="results-heading">Results</h2>
        <p className="muted">Run an optimization to see routes, ETAs, costs and constraint checks.</p>
      </section>
    );
  }
  const { summary, assumptions } = plan;
  return (
    <section className="panel" aria-labelledby="results-heading">
      <div className="panel-header">
        <h2 id="results-heading">Results</h2>
        <span className={`badge ${plan.feasible ? 'badge--ok' : 'badge--warn'}`}>
          {plan.feasible ? 'Feasible plan' : 'Constraints violated'}
        </span>
      </div>

      <dl className="summary-grid">
        <Stat label="Total distance" value={formatKm(summary.totalDistanceKm)} />
        <Stat label="Fuel cost" value={formatMoney(summary.totalFuelCost)} />
        <Stat label="Stops served" value={`${summary.stopsServed} / ${summary.stopsTotal}`} />
        <Stat label="Vehicles used" value={`${summary.vehiclesUsed} / ${summary.vehiclesAvailable}`} />
        <Stat label="All back at depot" value={formatHours(summary.makespanHours)} />
        <Stat label="Late stops" value={String(summary.lateStopCount)} />
      </dl>

      {assumptions.routingFallbackReason && (
        <div className="warning-box" role="status">
          <strong>Road routing unavailable — used straight-line distances.</strong> {assumptions.routingFallbackReason}. The
          public OSRM demo server is best-effort; try again shortly.
        </div>
      )}

      <p className="note">
        {assumptions.distanceNote} {assumptions.conditionsNote} Time factor ×{assumptions.timeFactor}
        {assumptions.deadlineHours != null ? ` · deadline ${formatHours(assumptions.deadlineHours)} after departure` : ' · no deadline'}.
        Heuristic solution (not guaranteed optimal) · solved in {plan.solver.elapsedMs} ms
        {plan.solver.deterministic ? '' : ' · search hit its time limit, so re-running may give a slightly different plan'}.
        {assumptions.geometryNote && <> {assumptions.geometryNote}</>}
        {assumptions.attribution && <> {assumptions.attribution}.</>}
      </p>

      {plan.unassigned.length > 0 && (
        <div className="warning-box" role="status">
          <strong>{plan.unassigned.length} stop(s) could not be assigned:</strong>
          <ul>
            {plan.unassigned.map((s) => (
              <li key={s.id}>
                {s.name} ({s.id}, demand {s.demand}) — {s.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {plan.routes.map((route, index) => (
        <article key={index} className="metric-card" style={{ borderLeftColor: vehicleColor(index) }}>
          <header className="metric-card__header">
            <span className="metric-title">
              <span className="swatch" style={{ background: vehicleColor(index) }} aria-hidden="true" />
              {route.vehicle.name}
            </span>
            {route.stops.length === 0 ? (
              <span className="muted">unused</span>
            ) : route.deadlineMet === false ? (
              <span className="badge badge--warn">{route.lateStopCount} late</span>
            ) : route.deadlineMet ? (
              <span className="badge badge--ok">on time</span>
            ) : null}
          </header>
          {route.stops.length > 0 && (
            <>
              <dl className="metric-grid">
                <Stat label="Distance" value={formatKm(route.distanceKm)} />
                <Stat label="Last delivery" value={formatHours(route.lastDeliveryHours)} />
                <Stat label="Back at depot" value={formatHours(route.completionHours)} />
                <Stat label="Fuel cost" value={formatMoney(route.fuelCost)} />
                <Stat label="Load" value={`${route.load} / ${route.vehicle.capacity} (${formatPercent(route.utilization)})`} />
                {route.osrmDrivingHours != null && (
                  <Stat label="OSRM drive time" value={`${formatHours(route.osrmDrivingHours)} (no traffic, no stops)`} />
                )}
              </dl>
              <p className="depot-line muted">Depart {plan.depot.name}</p>
              {/* Numbering matches the numbered markers on the map. */}
              <ol className="stop-list" aria-label={`${route.vehicle.name} stop order`}>
                {route.stops.map((s) => (
                  <li key={s.id} className={s.late ? 'late' : undefined}>
                    {s.name} <span className="muted">· arrives {formatHours(s.arrivalHours)}{s.late ? ' · late' : ''}</span>
                  </li>
                ))}
              </ol>
              <p className="depot-line muted">Return to {plan.depot.name} · {formatHours(route.completionHours)}</p>
            </>
          )}
        </article>
      ))}
    </section>
  );
}

function Stat({ label, value }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
