import test from 'node:test';
import assert from 'node:assert/strict';
import { MinHeap } from '../services/algorithms/priorityQueue.js';
import { mulberry } from './helpers/reference.js';

test('pop on empty heap returns null; peek reflects minimum', () => {
  const h = new MinHeap();
  assert.equal(h.pop(), null);
  assert.equal(h.peek(), null);
  h.push('a', 3);
  h.push('b', 1);
  assert.equal(h.peek().item, 'b');
  assert.equal(h.size, 2);
});

test('heap-sort of 2000 random priorities equals Array.prototype.sort', () => {
  const r = mulberry(9);
  const values = Array.from({ length: 2000 }, () => Math.floor(r() * 500)); // many duplicates
  const h = new MinHeap();
  values.forEach((v, i) => h.push(i, v));
  const popped = [];
  while (h.size) popped.push(h.pop().priority);
  assert.deepEqual(popped, [...values].sort((a, b) => a - b));
});

test('interleaved push/pop keeps the min-heap invariant', () => {
  const r = mulberry(3);
  const h = new MinHeap();
  const shadow = [];
  for (let i = 0; i < 3000; i += 1) {
    if (r() < 0.6 || shadow.length === 0) {
      const p = r() * 100;
      h.push(i, p);
      shadow.push(p);
    } else {
      shadow.sort((a, b) => a - b);
      assert.equal(h.pop().priority, shadow.shift());
    }
  }
});

test('NaN priority is rejected', () => {
  assert.throws(() => new MinHeap().push('x', Number.NaN), TypeError);
});
