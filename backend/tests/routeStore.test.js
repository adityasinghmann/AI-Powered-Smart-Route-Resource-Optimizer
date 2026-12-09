import test from 'node:test';
import assert from 'node:assert/strict';
import { RouteStore } from '../services/routeStore.js';

test('evicts the least-recently-used entry beyond maxEntries', () => {
  const store = new RouteStore({ maxEntries: 2, ttlMs: 1000 });
  store.set('a', 1);
  store.set('b', 2);
  assert.equal(store.get('a'), 1); // a is now most recently used
  store.set('c', 3);
  assert.equal(store.get('b'), null);
  assert.equal(store.get('a'), 1);
  assert.equal(store.get('c'), 3);
  assert.equal(store.size, 2);
});

test('entries expire after ttl and are removed on access or insert', () => {
  let now = 0;
  const store = new RouteStore({ maxEntries: 10, ttlMs: 100, now: () => now });
  store.set('a', 1);
  now = 50;
  store.set('b', 2);
  now = 120;
  assert.equal(store.get('a'), null);
  assert.equal(store.get('b'), 2);
  now = 500;
  store.set('c', 3); // sweeps expired b
  assert.equal(store.size, 1);
});

test('memory stays bounded under many inserts', () => {
  const store = new RouteStore({ maxEntries: 50, ttlMs: 1e9 });
  for (let i = 0; i < 10_000; i += 1) store.set(`r${i}`, i);
  assert.equal(store.size, 50);
  assert.equal(store.get('r9999'), 9999);
  assert.equal(store.get('r0'), null);
});
