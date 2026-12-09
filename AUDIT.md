# Repository Audit — Smart Route & Resource Optimizer

Audit date: 2026-12-09. Auditor scope: entire repository (backend, frontend, tests, docs).
Every **Confirmed** finding below was reproduced against the original code
(`bench/probe.mjs`-style scripts, outputs quoted). **Potential** = design weakness, not a demonstrable bug.

Severity scale: **Critical** (crash/hang/wrong core answer reachable by any client) · **High** (wrong
results or resource exhaustion under normal use) · **Medium** (misleading output, maintainability, robustness) · **Low** (polish).

---

## Summary

| # | Severity | Status | Finding |
|---|----------|--------|---------|
| C1 | Critical | Confirmed | Negative `trafficFactor`/`weatherFactor` makes A* loop forever (server hang) |
| C2 | Critical | Confirmed | Unbounded CPU work: 250 locations block the event loop for ~58 s; 1 MB body allows thousands |
| C3 | Critical | Confirmed | Stops that don't fit are **silently dropped** (2 of 10 assigned, no flag) |
| C4 | Critical | Confirmed | No input validation: missing/empty `locations` → 500; non-numeric coordinates accepted; duplicate IDs accepted |
| H1 | High | Confirmed | Depot is treated as a delivery stop; routes never start at or return to the depot |
| H2 | High | Confirmed | "TSP-then-split" allocation interleaves stops across vehicles (least-loaded vehicle per stop) → geographically incoherent routes |
| H3 | High | Confirmed | `demand: 0` is coerced to 1 (`stop.demand \|\| 1`) |
| H4 | High | Confirmed | Reported distance = straight-line km × traffic × weather; fuel cost inflated by traffic; depot legs omitted |
| H5 | High | Confirmed | Deadline "constraint" only multiplies fuel cost by 1.2; violation never reported |
| H6 | High | Confirmed | Result cache is unbounded and returns the same route `id` for different requests; cached id can point to an evicted route |
| H7 | High | Confirmed | Vulnerable dependency versions (npm audit: backend 1 critical/1 high/1 moderate; frontend high, incl. vite dev-server) |
| M1 | Medium | Confirmed | Dijkstra and A* are redundant: graph is complete and metric, so the shortest path is always the direct edge; Dijkstra is also run *per segment* and its result discarded |
| M2 | Medium | Confirmed | ACO cost O(iter · 2n · n²) with ants = 2n; no local search; quality worse than simple NN + 2-opt (see benchmarks) |
| M3 | Medium | Confirmed | Weak RNG: LCG with modulus 233 280; `seed: 0` silently becomes 42 (`\|\| 42`); same for `alpha: 0` etc. |
| M4 | Medium | Confirmed | Invalid JSON body returns HTTP 500 instead of 400; every error is 500 |
| M5 | Medium | Confirmed | `/simulate-traffic` broadcasts arbitrary unvalidated client payload (up to 1 MB) to every SSE client and has no effect on any route |
| M6 | Medium | Potential | SSE: no heartbeat (proxies drop idle streams), no client cap, writes to dead sockets not guarded, no graceful shutdown |
| M7 | Medium | Confirmed | `efficiencyScore = 1/distance` is meaningless and unexplained |
| M8 | Medium | Confirmed | Frontend: invalid JSON in textarea throws inside submit handler (no message); no loading state; duplicate submissions possible; vehicles not editable |
| M9 | Medium | Confirmed | Map draws one polyline through the whole TSP order, not per-vehicle routes; no depot/return legs; skipped stops invisible |
| M10 | Medium | Confirmed | "AI-powered" title unsupported: no learning/prediction anywhere; ACO is swarm-intelligence metaheuristic |
| L1 | Low | Confirmed | `backend/data/sample-data.json` unused (now the documented `curl` example); `.gitkeep` at root unnecessary (left, harmless) |
| L2 | Low | Confirmed | `?.toFixed?.(2) \|\| '-'` hides 0; list keys use index / vehicle name (duplicates possible) |
| L3 | Low | Confirmed | `request()` in frontend calls `response.json()` unconditionally — non-JSON error page crashes with a parse error |
| L4 | Low | Confirmed | Only 3 smoke tests; none check optimality, capacity, depot, validation or HTTP layer |

---

## Detailed findings

### C1 — Infinite loop on negative factors (server hang)
- **Files:** `services/optimizerService.js` (`optimizeRoute`), `services/algorithms/graph.js`, `astar.js`
- **Root cause:** factors are used unvalidated as multipliers on edge weights. A negative weight on an undirected
  edge is a negative cycle; A* keeps finding "shorter" g-scores and re-pushing forever.
- **Repro:** `optimizeRoute({...inst, trafficFactor: -1})` never returned (killed after 5 min).
- **Consequence:** one request permanently freezes the single-threaded server.
- **Fix:** strict validation (factors in [0.5, 5]); factors no longer touch graph weights at all (they scale *time* only).
- **Trade-off:** none.

### C2 — Unbounded computation / event-loop blocking
- **Files:** `optimizerService.js`, `tsp.js`, `server.js` (1 MB JSON limit)
- **Root cause:** ACO with `antCount = max(10, 2n)` × 80 iterations × O(n²) per ant ⇒ O(160 n³); plus
  Dijkstra re-run for every segment. No cap on `locations.length`.
- **Measured (original):** 10 → 20 ms, 50 → 578 ms, 100 → 4.4 s, **250 → 57.6 s**, all on the main thread.
  CPU profile at n=100: `antColonyTsp`+`pickNextNode` ≈ 90 % of time.
- **Fix:** input caps (locations ≤ 300, vehicles ≤ 50), O(n²)-per-pass heuristics, ACO opt-in and time-bounded,
  2 s search budget, optimization executed in a worker thread with a hard timeout and a concurrency cap.
- **Measured after:** 250 locations in ~0.6 s of solver time (0.72 s end-to-end over HTTP). During that solve the
  server answered 533 `/health` calls (worst 15 ms) vs. 1 call blocked for 511 ms without the worker.
- **Trade-off:** each job pays ~100–190 ms for worker start-up and result transfer; accepted for isolation and a hard kill.

### C3 — Silent loss of deliveries
- **File:** `optimizerService.js#allocateVehicles`
- **Root cause:** if no vehicle has room, the loop just `continue`s; the stop disappears from the output.
- **Repro:** 9 stops, one vehicle of capacity 5 → 2 stops assigned, response has no indication.
- **Fix:** solver returns `unassigned[]` with a reason per stop and `feasible: false`; stops with demand larger than
  every vehicle are rejected explicitly.

### C4 — Missing validation
- `{}` → `TypeError: locations is not iterable` → 500. `{locations: []}` → 500.
  `{lat: "x"}` accepted and produces distance 0. Duplicate ids `A,A,B` accepted (Map collapses them).
- **Fix:** hand-written validator (`validation.js`, no dependency) returning 400 with a list of field errors.

### H1/H2 — Depot and VRP model are wrong
- The depot is just another TSP node: tour starts wherever ant 0 started (`S21`, `S81` …), the depot is assigned to a
  vehicle and consumes capacity, and no route includes depot→first or last→depot legs.
- Allocation iterates the TSP order and gives each stop to the *least-loaded* vehicle, so consecutive stops alternate
  between vehicles. Each vehicle therefore zig-zags across the whole region.
- **Fix:** proper capacitated VRP: depot = first location (or `depotId`), every route is depot → stops → depot,
  regret-2 insertion construction (handles a heterogeneous, limited fleet and deadlines directly — Clarke–Wright was
  considered but assumes identical, unlimited vehicles), capacity repair, then 2-opt / or-opt / relocate / swap and
  seeded Large Neighbourhood Search.

### H4 — Unit inconsistency
- `weight = km × traffic × weather` is labelled and summed as "distance"; fuel = weight × cost/km, so doubling traffic
  doubles fuel cost and reported distance (259.7 vs 126.3 "km").
- **Fix:** distance stays in km. Traffic & weather multiply **travel time** only. Fuel = km × cost/km.
  Straight-line (great-circle) distances are labelled as such everywhere.

### H5 — Deadline not a constraint
- Missing the deadline multiplies fuel by 1.2 (16.12 → 19.34) and nothing else.
- **Fix:** deadline = latest allowed arrival at the last delivery (hours after departure). Solver tries to respect it;
  violations are reported per vehicle and `feasible` becomes false.

### H6 — Cache
- `utils/cache.js` never evicts entries that aren't re-read (memory grows with unique requests, each key is the whole
  request JSON). Identical requests get the same `id`, while `storedRoutes` evicts by count — the cached id can 404.
- **Fix:** removed the cache (results are deterministic and cheap after the algorithm fixes); a single bounded
  LRU+TTL route store remains.

### M1 — Dijkstra / A* redundancy
- On a complete graph whose weights are great-circle distances (triangle inequality holds), the shortest path between
  two nodes is always the direct edge. Both algorithms therefore return the edge weight; Dijkstra's full
  single-source result was computed per segment (O(n · n² log n)) and only one value kept as `dijkstraCost`.
- **Decision:** Dijkstra is given a real job: when the client supplies a sparse **road network** (`roads: [{from,to,km}]`),
  the distance matrix is built with one Dijkstra per location (all-pairs over the sparse graph) and paths are
  reconstructed for the map; unreachable stops are reported. Without roads, the straight-line matrix is used directly.
  A* is removed: with all-pairs needed, n single-source Dijkstra runs dominate n² A* queries, and its only previous
  use was redundant.

### M2 — ACO quality/cost
Measured (README → Benchmarks): plain ACO without local search is 100–1000× slower than NN + 2-opt + or-opt and, at
n ≥ 50, produces longer tours (at n ≥ 100 it never improved on its nearest-neighbour seed within 100 iterations).
ACO + local search gives the shortest single-vehicle tours (3–4 % shorter than 2-opt + or-opt at n ≥ 100) at 10–100×
the time. On multi-vehicle plans (routes of ~12 stops) ACO polishing gave **no** measurable gain, so it is opt-in.

### M5 — `/simulate-traffic`
- Echoes any body fields to all SSE subscribers; changes nothing.
- **Fix:** it now takes `{ routeId, trafficFactor, weatherFactor }`, re-evaluates the stored plan's ETAs/deadlines
  under the new (validated) factors, returns the re-evaluation, and broadcasts only a small server-built summary.
  It is explicitly labelled a simulation.

### M10 — AI claims
No component learns from data or predicts anything. ACO is a nature-inspired (swarm-intelligence) metaheuristic —
legitimately "computational intelligence", not machine learning. Docs and UI were reworded accordingly. No ML
model was added: there is no traffic dataset to train or evaluate one on, and synthetic data would prove nothing.

---

## Resolution status
All Critical and High findings (C1–C4, H1–H7) and all Medium findings are fixed; each has regression tests
(see `backend/tests/`). L1–L4 fixed. Details of the changes: README → "Design decisions" and PROGRESS.md.

## Independent review (fresh reviewer, after implementation)
It fuzzed 400 adversarial instances (duplicate coordinates, zero demands, capacity 1, impossible deadlines, disconnected
roads, ACO mode) and found 0 invariant violations. Issues it confirmed, all now fixed with regression tests:

| Severity | Issue | Fix |
|---|---|---|
| Medium | Same seed gave different plans when the 2 s cap was hit (large instance + deadline); docs claimed determinism | `solver.deterministic` flag, UI note, docs corrected |
| Medium | `/simulate-traffic` docs claimed order stays optimal; false with a deadline | response/UI/docs say re-optimising may reduce lateness |
| Medium | Vehicle name passed to Leaflet `bindTooltip` as a string → HTML injection | DOM text node; verified in a headless browser |
| Low | Simulation ignored unassigned stops; empty route reported `deadlineMet: true` | `unassignedCount`, `feasible`, `null` for empty routes |
| Low | SIGTERM turned in-flight jobs into 500; new connections accepted during shutdown | `server.close()` first; runner rejects with 503 |
| Low | Late simulate response could attach to a newer plan | plan-id check; Simulate disabled while optimizing |
| Low | React key collision on duplicate vehicle names; routes at depot coordinates hidden | index keys; filter by stop count |
| Low (suspected) | Fractional demands: 0.1 + 0.2 > 0.3 rejected exact fit; τmax without zero guard; JSON parsed before the rate limit | capacity epsilon, guard, limiter before parser |

## Improvements intentionally rejected
- **Database / Redis / queues** — no persistence requirement; bounded in-memory store is sufficient and documented.
- **Real road routing (OSRM/Google)** — external service/cost; instead, optional client-supplied road graph.
- **ML traffic prediction / LLM** — no data, no evaluation method; would be decorative.
- **Validation library (zod/joi), helmet, cors, rate-limit packages** — each replaced by < 60 lines of local code.
- **Frontend test stack (vitest + jsdom + testing-library)** — pure UI logic was extracted to `src/lib/` and is tested
  with `node:test` (zero extra dependencies). Component rendering is verified by the production build + manual run.
