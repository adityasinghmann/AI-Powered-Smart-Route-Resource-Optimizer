import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { vehicleColor } from '../lib/format';

const DEFAULT_VIEW = [[37.7749, -122.4194], 12];
const OSRM_ATTRIBUTION = 'Routes: <a href="https://project-osrm.org">OSRM</a>';

/** Leaflet is driven imperatively; React only owns the container div. */
export default function RouteMap({ plan }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);

  useEffect(() => {
    const map = L.map(containerRef.current).setView(...DEFAULT_VIEW);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    // OSRM's usage policy asks for credit wherever its routes are shown.
    map.attributionControl.removeAttribution(OSRM_ATTRIBUTION);
    if (plan?.assumptions?.distanceModel === 'osrm') map.attributionControl.addAttribution(OSRM_ATTRIBUTION);
    if (!plan) {
      map.setView(...DEFAULT_VIEW);
      return;
    }

    const bounds = L.latLngBounds([]);
    plan.routes.forEach((route, index) => {
      if (route.stops.length === 0) return;
      const color = vehicleColor(index);
      L.polyline(route.path, { color, weight: 4, opacity: 0.85 })
        .bindTooltip(textNode(route.vehicle.name), { sticky: true })
        .addTo(layer);
      route.stops.forEach((stop) => {
        L.marker([stop.lat, stop.lng], { icon: numberIcon(stop.sequence, color, stop.late), keyboard: true, title: `${route.vehicle.name} stop ${stop.sequence}: ${stop.name}` })
          .bindPopup(popup([`${stop.name} (${stop.id})`, `${route.vehicle.name} · stop ${stop.sequence}`, `Demand ${stop.demand}`, stop.late ? 'Arrives after the deadline' : null]))
          .addTo(layer);
        bounds.extend([stop.lat, stop.lng]);
      });
    });

    plan.unassigned.forEach((stop) => {
      L.circleMarker([stop.lat, stop.lng], { radius: 9, color: '#b91c1c', weight: 3, dashArray: '3 3', fillOpacity: 0.15 })
        .bindPopup(popup([`${stop.name} (${stop.id})`, 'Not assigned', stop.reason]))
        .addTo(layer);
      bounds.extend([stop.lat, stop.lng]);
    });

    const { depot } = plan;
    L.marker([depot.lat, depot.lng], { icon: depotIcon(), zIndexOffset: 1000, title: `Depot: ${depot.name}` })
      .bindPopup(popup([`${depot.name} (${depot.id})`, 'Depot — all routes start and end here']))
      .addTo(layer);
    bounds.extend([depot.lat, depot.lng]);

    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 15 });
  }, [plan]);

  return <div ref={containerRef} className="route-map" role="region" aria-label="Map of optimized vehicle routes" />;
}

// Build popup/icon content with DOM APIs so user-supplied names are never interpreted as HTML.
function popup(lines) {
  const root = document.createElement('div');
  lines.filter(Boolean).forEach((text, i) => {
    const el = document.createElement(i === 0 ? 'strong' : 'div');
    el.textContent = text;
    root.append(el);
  });
  return root;
}

function textNode(text) {
  const el = document.createElement('span');
  el.textContent = text;
  return el;
}

function numberIcon(n, color, late) {
  const el = document.createElement('div');
  el.className = `stop-icon${late ? ' stop-icon--late' : ''}`;
  el.style.background = color;
  el.textContent = String(n);
  return L.divIcon({ html: el, className: '', iconSize: [24, 24], iconAnchor: [12, 12] });
}

function depotIcon() {
  const el = document.createElement('div');
  el.className = 'depot-icon';
  el.textContent = 'D';
  return L.divIcon({ html: el, className: '', iconSize: [28, 28], iconAnchor: [14, 14] });
}
