export function formatHours(hours) {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return '—';
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

export const formatKm = (km) => (Number.isFinite(km) ? `${km.toFixed(km < 10 ? 2 : 1)} km` : '—');
export const formatMoney = (x) => (Number.isFinite(x) ? x.toFixed(2) : '—');
export const formatPercent = (ratio) => (Number.isFinite(ratio) ? `${Math.round(ratio * 100)}%` : '—');

/** Distinct, colour-blind-friendlier palette (Okabe–Ito based); vehicles are also labelled by name. */
const PALETTE = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#7A5C00', '#000000'];
export const vehicleColor = (index) => PALETTE[index % PALETTE.length];
