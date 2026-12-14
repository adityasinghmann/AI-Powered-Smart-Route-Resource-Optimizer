// Sample data shown on first load. The first location is the depot unless a depot is chosen in the form.
export const sampleLocations = [
  { id: 'WH', name: 'Warehouse', lat: 37.7749, lng: -122.4194 },
  { id: 'A1', name: 'Mission Bakery', lat: 37.7599, lng: -122.4148, demand: 3 },
  { id: 'A2', name: 'Castro Pharmacy', lat: 37.7609, lng: -122.435, demand: 2 },
  { id: 'A3', name: 'Haight Books', lat: 37.7692, lng: -122.4481, demand: 4 },
  { id: 'A4', name: 'Marina Deli', lat: 37.8037, lng: -122.4368, demand: 3 },
  { id: 'A5', name: 'North Beach Cafe', lat: 37.8061, lng: -122.4103, demand: 2 },
  { id: 'A6', name: 'SoMa Office', lat: 37.7785, lng: -122.3971, demand: 5 },
  { id: 'A7', name: 'Dogpatch Studio', lat: 37.7577, lng: -122.3874, demand: 1 },
  { id: 'A8', name: 'Sunset Market', lat: 37.7535, lng: -122.4942, demand: 4 }
];

export const sampleVehicles = [
  { name: 'Van-A', capacity: 14, speedKph: 30, fuelCostPerKm: 0.18 },
  { name: 'Van-B', capacity: 12, speedKph: 28, fuelCostPerKm: 0.16 }
];

export const defaultSettings = {
  deadlineHours: '2',
  serviceMinutes: '5',
  trafficFactor: '1',
  weatherFactor: '1',
  algorithm: 'local-search',
  objective: 'distance',
  // 'osrm' = real road distances and road-following routes from the public OSRM server (via the backend).
  distanceModel: 'osrm'
};

// Must match backend validation (backend/utils/validation.js).
export const LIMITS = { maxLocations: 300, maxVehicles: 50, factorMin: 0.5, factorMax: 5 };
