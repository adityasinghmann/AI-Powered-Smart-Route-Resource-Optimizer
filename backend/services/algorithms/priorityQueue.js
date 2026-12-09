/**
 * Binary min-heap keyed by numeric priority.
 * push / pop: O(log n); peek / size: O(1).
 * Duplicate items are allowed (Dijkstra uses "lazy deletion" and skips stale entries).
 */
export class MinHeap {
  #heap = [];

  get size() {
    return this.#heap.length;
  }

  peek() {
    return this.#heap[0] ?? null;
  }

  push(item, priority) {
    if (Number.isNaN(priority)) throw new TypeError('priority must be a number');
    const heap = this.#heap;
    heap.push({ item, priority });
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].priority <= heap[i].priority) break;
      [heap[parent], heap[i]] = [heap[i], heap[parent]];
      i = parent;
    }
  }

  pop() {
    const heap = this.#heap;
    if (heap.length === 0) return null;
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let smallest = i;
        if (l < heap.length && heap[l].priority < heap[smallest].priority) smallest = l;
        if (r < heap.length && heap[r].priority < heap[smallest].priority) smallest = r;
        if (smallest === i) break;
        [heap[smallest], heap[i]] = [heap[i], heap[smallest]];
        i = smallest;
      }
    }
    return top;
  }
}
