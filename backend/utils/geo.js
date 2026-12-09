export const EARTH_RADIUS_KM = 6371.0088; // IUGG mean Earth radius

const toRad = (deg) => (deg * Math.PI) / 180;

/**
 * Great-circle ("as the crow flies") distance in kilometres between two WGS-84 points.
 * This is a lower bound on road distance, not a road distance.
 */
export function haversineKm(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  // Clamp guards against a > 1 from floating-point error for antipodal points.
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}
