/**
 * Mulberry32: tiny, fast 32-bit PRNG with a full 2^32 period.
 * Used so that every stochastic algorithm (ACO) is reproducible from a seed.
 * Not cryptographically secure — never use for security purposes.
 */
export function createRng(seed = 42) {
  let state = Number.isInteger(seed) ? seed >>> 0 : 42;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
