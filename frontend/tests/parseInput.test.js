import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPayload } from '../src/lib/parseInput.js';
import { sampleLocations, sampleVehicles, defaultSettings } from '../src/lib/defaults.js';
import { formatHours, formatKm, formatPercent } from '../src/lib/format.js';

const base = {
  locationsText: JSON.stringify(sampleLocations),
  vehiclesText: JSON.stringify(sampleVehicles),
  settings: defaultSettings
};

test('sample data produces a valid payload with numeric settings', () => {
  const { payload, errors } = buildPayload(base);
  assert.deepEqual(errors, []);
  assert.equal(payload.locations.length, sampleLocations.length);
  assert.deepEqual(payload.constraints, { deadlineHours: 2, serviceMinutes: 5 });
  assert.equal(payload.trafficFactor, 1);
  assert.deepEqual(payload.options, { algorithm: 'local-search', objective: 'distance', distanceModel: 'osrm' });
});

test('invalid JSON is reported instead of throwing', () => {
  const { payload, errors } = buildPayload({ ...base, locationsText: '[{"id": "WH",' });
  assert.equal(payload, null);
  assert.match(errors[0], /^Locations: invalid JSON/);
});

test('field-level problems are all listed', () => {
  const { errors } = buildPayload({
    ...base,
    locationsText: JSON.stringify([{ id: 'D', lat: 0, lng: 0 }, { id: 'D', lat: 95, lng: 'x', demand: -1 }]),
    vehiclesText: JSON.stringify([{ capacity: 0, speedKph: 40 }])
  });
  assert.deepEqual(errors, [
    'Location #2: duplicate id "D".',
    'Location #2: "lat" must be a number between -90 and 90.',
    'Location #2: "lng" must be a number between -180 and 180.',
    'Location #2: "demand" must be a non-negative number.',
    'Vehicle #1: "capacity" must be a positive number.'
  ]);
});

test('empty deadline means "no deadline"; out-of-range factors rejected', () => {
  const noDeadline = buildPayload({ ...base, settings: { ...defaultSettings, deadlineHours: '' } });
  assert.equal(noDeadline.payload.constraints.deadlineHours, undefined);
  const bad = buildPayload({ ...base, settings: { ...defaultSettings, trafficFactor: '-1', deadlineHours: 'abc' } });
  assert.ok(bad.errors.some((e) => e.startsWith('Traffic factor')));
  assert.ok(bad.errors.some((e) => e.startsWith('Deadline')));
});

test('formatters', () => {
  assert.equal(formatHours(1.5), '1 h 30 min');
  assert.equal(formatHours(0.25), '15 min');
  assert.equal(formatHours(null), '—');
  assert.equal(formatKm(0), '0.00 km'); // zero is shown, not hidden
  assert.equal(formatKm(123.456), '123.5 km');
  assert.equal(formatPercent(0.876), '88%');
});
