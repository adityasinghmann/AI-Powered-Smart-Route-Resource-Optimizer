# Smart Route & Resource Optimizer

A lightweight full-stack **vehicle-routing optimizer**. Give it a depot, delivery stops (with demand), and a fleet
(capacity, speed, fuel cost per km). It assigns stops to vehicles and orders each vehicle's route to minimise total
distance (or fuel cost). It respects vehicle capacities, reports any deadline violations or undeliverable stops,
and draws every vehicle's route on a map.

> **On the name:** the repository is called "AI-Powered", but nothing in it is machine learning — no model is
> trained and nothing is predicted. The intelligence is **heuristic optimization**: regret insertion, local search,
> Large Neighbourhood Search, and an optional **Ant Colony Optimization** (a nature-inspired, swarm-intelligence
> metaheuristic). See [AI capability assessment](#ai-capability-assessment).

---

## Contents
[Features](#features) · [Architecture](#architecture) · [Tech stack](#technology-stack) · [Algorithms](#algorithms) ·
[Objectives & constraints](#optimization-objective-and-constraints) · [API](#api) · [Install & run](#installation) ·
[Road routing (OSRM)](#road-routing-osrm) · [Testing](#testing) · [Benchmarks](#benchmarks) · [Design decisions](#design-decisions-and-trade-offs) ·
[Deployment](#deployment) · [Limitations](#known-limitations)

## Features
- Capacitated multi-vehicle routing (CVRP) with a **heterogeneous, limited fleet**; every route starts and ends at the depot.
- No stop is ever silently dropped: stops that cannot be served are listed with a reason
  (too heavy for any vehicle, not enough fleet capacity, unreachable on the road network).
- Deadline (latest arrival) and per-stop service time; late stops are flagged, and the plan is marked infeasible.
- Three distance models: **real road distances from OSRM** (OpenStreetMap; the UI default), **straight-line**
  (great-circle; the API default, works offline), or the shortest path over **road segments you supply**.
- With OSRM, each vehicle's route is drawn **along actual streets**, with OSRM's free-flow drive time per route.
  If OSRM is unreachable the plan falls back to straight-line distances and says why.
- Traffic/weather **multipliers on travel time** (user-supplied simulation, not live data) and a *what-if* endpoint
  that re-times a stored plan, keeping its stop order, under new conditions.
- Reproducible results for a given seed whenever the search completes its iterations (`solver.deterministic`);
  bounded runtime; work runs in a worker thread so the API stays responsive.
- Live notifications over Server-Sent Events.

## Architecture

```mermaid
flowchart LR
  subgraph Browser [React + Vite + Leaflet]
    F[OptimizerForm<br/>client-side validation] --> A[App state]
    A --> M[RouteMap<br/>per-vehicle polylines]
    A --> R[ResultsPanel<br/>metrics, violations]
    A --> L[LiveUpdates<br/>what-if + SSE status]
  end
  A -- "fetch POST /optimize-route" --> X
  L -- "EventSource GET /events" --> H
  subgraph Server [Node.js + Express]
    X[middleware: security headers · CORS · JSON limit · rate limit] --> C[controllers]
    C --> V[validation.js]
    C --> J[JobRunner<br/>concurrency cap + timeout]
    J -- worker_threads --> W[optimizerWorker → planRoutes]
    C --> RS[routingService<br/>OSRM table + route geometry] -- HTTPS --> O[(OSRM server)]
    W --> DM[distanceMatrix<br/>haversine / Dijkstra / OSRM]
    W --> S[vrp.js<br/>regret insertion · local search · LNS · ACO]
    W --> MT[metrics.js]
    C --> ST[(RouteStore<br/>LRU + TTL, in memory)]
    C --> H[EventHub (SSE)]
  end
```

**Request lifecycle (`POST /optimize-route`)**
1. Express middleware adds security headers, applies CORS, rate-limits per IP, then parses JSON (256 kB limit).
2. `validation.js` normalises the request or returns **400** with every field error at once.
3. If `options.distanceModel` is `"osrm"`, `routingService` fetches the road-distance matrix from OSRM (one `/table`
   request) on the main thread, so the solver in the worker stays pure and offline.
4. `JobRunner` rejects with **503** if too many jobs are running; otherwise it starts a **worker thread**
   (killed with **504** if it exceeds `JOB_TIMEOUT_MS`).
5. In the worker, `planRoutes` builds the n×n distance matrix and runs `solveVrp`. `evaluateRoute` then computes
   km, ETAs, fuel, load, and deadline status, and route paths are expanded for the map.
6. With OSRM, each used vehicle's path is replaced by OSRM road geometry (one `/route` request per vehicle).
7. The controller assigns an id, stores the plan in the bounded `RouteStore`, broadcasts a small `route-optimized`
   SSE event, and replies **201** with `Location: /routes/:id`.
8. The browser draws one coloured polyline per vehicle, with numbered stops (numbers match the list), the depot, and
   unassigned stops as dashed red rings.

### Project structure
```text
backend/
  server.js              process entry: listen + graceful shutdown (SIGINT/SIGTERM)
  app.js                 createApp(): middleware, routes, dependency wiring (used by tests)
  config.js              every tunable, overridable by environment variables
  controllers/           HTTP handlers (thin: validate → service → respond)
  middlewares/           security headers + CORS, rate limit, error handler
  services/
    optimizerService.js  planRoutes() (pure) and reevaluatePlan()
    jobRunner.js         worker-thread execution, timeout, concurrency cap
    osrmClient.js        OSRM HTTP client: table + route, throttle, LRU cache, timeouts, User-Agent
    routingService.js    OSRM distances before the solve, road geometry after it, fallback rules
    optimizerWorker.js   worker entry point
    routeStore.js        LRU + TTL in-memory store
    algorithms/          priorityQueue, dijkstra, distanceMatrix, tsp, vrp, metrics
  utils/                 validation, geo (haversine), seeded RNG, SSE hub, HttpError
  tests/                 node:test suites + brute-force reference solvers
  bench/benchmark.js     reproducible benchmarks (npm run bench)
  data/sample-data.json  example request
frontend/
  src/components/        OptimizerForm, RouteMap, ResultsPanel, LiveUpdates
  src/hooks/             useEventStream (EventSource with status)
  src/lib/               pure logic: input parsing/validation, formatting, defaults
  src/services/api.js    fetch wrapper (abort, non-JSON errors, error details)
  tests/                 node:test tests for src/lib
```

## Technology stack
| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js ≥ 20 (ES modules) | `worker_threads`, built-in `node:test`, `fetch` |
| HTTP | Express 5 | async error propagation; the only backend dependency |
| Concurrency | `worker_threads` | CPU-bound solver must not block the event loop (measured below) |
| Real-time | Server-Sent Events | one-way server→browser; plain HTTP; browser reconnects automatically |
| Storage | in-memory LRU + TTL `Map` | no persistence requirement; bounded memory |
| Frontend | React 18, Vite 8 | small SPA; fast build |
| Map | Leaflet 1.9 + OpenStreetMap tiles | free, no API key; used directly (no wrapper library) |
| Road routing | OSRM HTTP API (public demo server by default) | free, no API key; built-in `fetch`, no SDK |
| Styling | plain CSS | no framework needed |
| Tests | `node:test` (backend and frontend logic) | zero test dependencies |

Runtime dependencies: **backend 1** (`express`), **frontend 3** (`react`, `react-dom`, `leaflet`).

## Algorithms

All algorithms live in `backend/services/algorithms/` and are pure functions, so each can be tested on its own.
n = number of locations, k = stops in one route, V = number of vehicles.

| Component | What it does | Time | Space |
|---|---|---|---|
| `haversineKm` | great-circle distance on a sphere (R = 6371.0088 km) | O(1) | O(1) |
| `buildDistanceMatrix` (straight-line) | all pairs | O(n²) | O(n²) |
| `MinHeap` | binary heap priority queue | push/pop O(log n) | O(n) |
| `dijkstra` | single-source shortest paths, non-negative weights, lazy deletion | O((V+E) log V) | O(V+E) |
| `buildDistanceMatrix` (road network) | one Dijkstra per location over supplied road segments | O(n·(n+E) log n) | O(n²) |
| `nearestNeighborRoute` | greedy tour construction | O(k²) | O(k) |
| `twoOpt` | reverse segments while it shortens the tour | O(k²) per pass | O(k) |
| `orOpt` | move chains of 1–3 stops (either orientation) | O(k²) per pass | O(k) |
| `antColonyRoute` | MAX–MIN Ant System + local search on the iteration-best ant | O(iter·ants·k²) | O(k²) |
| `solveVrp` construction | regret-2 insertion with per-(stop, vehicle) caching | ≈ O(n²·V) | O(n·V) |
| `solveVrp` improvement | relocate / swap / 2-opt / or-opt over "dirty" routes; LNS (250 iterations) | ≈ O(n²) per pass | O(n) |
| `evaluateRoute` | km, arrival times, fuel, load, deadline per route | O(k) | O(k) |

### Why the graph search is only used with road data
The original code built a **complete graph** of straight-line distances and then ran Dijkstra *and* A* between every
consecutive pair of stops. On a complete graph whose weights obey the triangle inequality, the shortest path between
two nodes is always the direct edge, so both searches did redundant work. Now:
- **No `roads` in the request** → the straight-line matrix is used directly (no graph search).
- **`roads` supplied** (sparse, undirected segments between locations) → **Dijkstra** from every location gives the
  true shortest-path distances; paths through intermediate locations are drawn on the map, and stops with no
  connection to the depot are reported as unreachable. **A\*** was removed: all-pairs distances are needed, and n
  single-source Dijkstra runs do that more cheaply than n² separate A* queries.

### Vehicle routing (`vrp.js`)
1. **Pre-check:** a stop heavier than the largest vehicle, or unreachable from the depot, is rejected with a reason.
2. **Regret-2 insertion:** for every unplaced stop, find its cheapest feasible insertion (vehicle, position) and its
   second-cheapest. Insert the stop with the largest difference (the "regret") first, because it has the most to lose
   if its best option disappears. Deadline-feasible insertions are tried first; leftovers may be placed late (and are
   then flagged).
3. **Capacity repair:** if a stop doesn't fit anywhere, try moving one stop out of a vehicle to make room.
4. **Local search** until no improving move remains: 2-opt and or-opt inside routes, *relocate* (move a stop to
   another vehicle) and *swap* (exchange stops between vehicles).
5. **Large Neighbourhood Search (ruin & recreate):** remove 2–20 stops (alternately a geographic cluster or a random
   sample), re-insert them with noisy regret insertion, then run local search. Acceptance uses record-to-record travel
   (slightly worse plans are accepted early on, with a threshold that shrinks to zero), and the best plan seen is
   kept. 250 iterations with a seeded RNG make the result reproducible.
6. **Optional ACO polish** (`options.algorithm: "aco"`): re-sequence each final route with MAX–MIN ACO + local search.

Solutions are compared **lexicographically**: fewer unassigned stops, then fewer late stops, then lower cost.

### Ant Colony Optimization (MAX–MIN Ant System)
Each ant builds a tour from the depot, choosing the next stop *j* with probability ∝ τᵢⱼ^α · ηᵢⱼ^β, where η = 1/distance
and τ is the pheromone. After each iteration, pheromone evaporates by a factor (1 − ρ), and only the iteration-best
ant (or, every 5th iteration, the best-so-far ant) deposits 1/L on its edges. τ is clamped to [τmin, τmax], which
keeps every probability strictly positive (no division by zero or NaN) and prevents premature convergence. The
iteration-best tour is improved with 2-opt + or-opt (a hybrid ACO). Defaults: α = 1, β = 3, ρ = 0.1, ants = min(k, 20),
100 iterations, stop after 30 without improvement, plus a time budget. **No optimality guarantee.**

## Optimization objective and constraints
| Item | Meaning |
|---|---|
| Objective `distance` (default) | minimise total km driven, including depot departure and return legs |
| Objective `cost` | minimise Σ km × `fuelCostPerKm` per vehicle |
| Capacity | hard: a vehicle's total demand ≤ its capacity |
| Fleet size | hard: only the supplied vehicles; overflow stops are reported as unassigned |
| Deadline `deadlineHours` | soft: latest allowed arrival at any stop, in hours after departure; violations are flagged |
| Service time `serviceMinutes` | time spent at each stop; adds to all later arrival times |
| Traffic × weather | multiplies **travel time only** (not distance or fuel); allowed range 0.5–5 each |

**Units:** km, hours, km/h, and currency per km. `feasible` is `true` only when nothing is unassigned and nothing is late.

## API
Base URL: `http://localhost:5000`. Errors are always JSON: `{ "message": "...", "details": [...]? }`.

| Method | Path | Success | Errors |
|---|---|---|---|
| GET | `/health` | 200 `{status, uptimeSeconds, activeJobs, storedRoutes, eventClients}` | — |
| GET | `/vehicles` | 200 default fleet (used when a request omits `vehicles`) | — |
| POST | `/optimize-route` | **201** plan + `Location` header | 400 validation / malformed JSON, 413 body too large, 429 rate limit, 503 busy or shutting down, 504 timeout |
| GET | `/routes/:id` | 200 stored plan | 404 unknown or expired (TTL 1 h, max 200 plans) |
| POST | `/simulate-traffic` | 200 re-timed plan, same stop order (`{routeId, trafficFactor, weatherFactor}`) → per-route ETAs, `allDeadlinesMet`, `unassignedCount`, `feasible` | 400, 404, 429 |
| GET | `/events` | SSE stream: `connected`, `route-optimized`, `traffic-simulated`; heartbeat every 25 s | 503 too many clients |

### `POST /optimize-route` request
```jsonc
{
  "locations": [                       // 2–300; the first is the depot unless depotId is given
    { "id": "WH", "name": "Warehouse", "lat": 37.7749, "lng": -122.4194 },
    { "id": "C1", "lat": 37.7599, "lng": -122.4148, "demand": 3 }   // demand ≥ 0, default 1
  ],
  "depotId": "WH",                     // optional
  "vehicles": [                        // optional (default fleet), 1–50
    { "name": "Van-A", "capacity": 10, "speedKph": 30, "fuelCostPerKm": 0.18 }
  ],
  "constraints": { "deadlineHours": 2, "serviceMinutes": 5 },   // both optional
  "trafficFactor": 1.1, "weatherFactor": 1.05,                  // optional, 0.5–5, default 1
  "roads": [ { "from": "WH", "to": "C1", "km": 2.4 } ],         // optional, ≤ 5000; km defaults to straight-line
  "options": { "objective": "distance", "algorithm": "local-search", "seed": 42,
               "distanceModel": "osrm" }   // "straight-line" (default) | "osrm"; "osrm" cannot be combined with "roads"
}
```
Response (abridged):
```jsonc
{
  "id": "route-…", "generatedAt": "…", "feasible": true,
  "summary": { "totalDistanceKm": 16.48, "totalFuelCost": 3.84, "vehiclesUsed": 2, "vehiclesAvailable": 2,
               "stopsTotal": 5, "stopsServed": 5, "unassignedCount": 0, "lateStopCount": 0, "makespanHours": 0.91 },
  "depot": { … },
  "routes": [ { "vehicle": { … }, "stops": [ { "sequence": 1, "id": "C1", "legKm": 1.7, "arrivalHours": 0.06, "late": false, … } ],
                "distanceKm": …, "lastDeliveryHours": …, "completionHours": …, "fuelCost": …, "load": 8,
                "utilization": 0.8, "deadlineMet": true, "lateStopCount": 0, "path": [[lat, lng], …] } ],
  "unassigned": [ { "id": "C9", "reason": "demand 20 exceeds the largest vehicle capacity (15)", … } ],
  "assumptions": { "distanceModel": "straight-line", "distanceNote": "…", "timeFactor": 1.155, … },
  "solver": { "lnsIterations": 250, "lnsAccepted": …, "stoppedBy": "iterations", "deterministic": true, "elapsedMs": 41 }
}
```
Try it: `curl -X POST localhost:5000/optimize-route -H "content-type: application/json" -d @backend/data/sample-data.json`

## Installation
Requirements: Node.js 20 or newer, npm.

```bash
# backend
cd backend
npm install
npm start            # or: npm run dev  (auto-restart on change)
# → http://localhost:5000

# frontend (second terminal)
cd frontend
npm install
npm run dev          # → http://localhost:5173
```
Set `VITE_API_BASE_URL` if the API isn't on `http://localhost:5000`.

### Configuration (environment variables, backend)
| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 5000 | listen port |
| `CORS_ORIGINS` | `*` | comma-separated allowed origins (`*` is acceptable here: no cookies or auth) |
| `TRUST_PROXY` | false | set `true` behind a reverse proxy so rate limiting sees real client IPs |
| `BODY_LIMIT` | 256kb | maximum JSON body size |
| `MAX_LOCATIONS` / `MAX_VEHICLES` / `MAX_ROADS` | 300 / 50 / 5000 | input caps (computational-DoS protection) |
| `SEARCH_TIME_LIMIT_MS` | 2000 | solver search budget (safety cap) |
| `JOB_TIMEOUT_MS` | 15000 | hard kill for a worker job |
| `MAX_CONCURRENT_JOBS` | min(2, CPUs) | further jobs receive 503 |
| `USE_WORKER_THREADS` | true | set `false` to run in-process (not recommended) |
| `ROUTE_STORE_MAX` / `ROUTE_STORE_TTL_MS` | 200 / 3 600 000 | stored-plan bounds |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | 30 / 60 000 | per-IP limit for POST endpoints (0 disables) |
| `SSE_MAX_CLIENTS` / `SSE_HEARTBEAT_MS` | 100 / 25 000 | event-stream bounds |
| `LOG_REQUESTS` | true | one log line per request |
| `OSRM_ENABLED` | true | `false` turns road routing off (requests for `osrm` then fall back) |
| `OSRM_BASE_URL` | `https://router.project-osrm.org` | OSRM server; point at your own for real use |
| `OSRM_PROFILE` | driving | OSRM profile (the public demo server only serves driving) |
| `OSRM_USER_AGENT` | `SmartRouteOptimizer/1.0 (+repo URL)` | identifies the app, as the demo server's policy requires |
| `OSRM_TIMEOUT_MS` | 8000 | per-request timeout |
| `OSRM_MIN_INTERVAL_MS` | 1000 | minimum gap between OSRM requests, process-wide |
| `OSRM_MAX_TABLE_LOCATIONS` | 100 | larger requests use straight-line distances |
| `OSRM_MAX_ROUTE_WAYPOINTS` | 100 | longer routes are split into several `/route` requests |
| `OSRM_MAX_GEOMETRY_REQUESTS` | 10 | `/route` requests per plan; further routes are drawn straight |
| `OSRM_FALLBACK` | true | `false` = answer **502** instead of falling back when OSRM fails |
| `OSRM_CACHE_SIZE` / `OSRM_CACHE_TTL_MS` | 100 / 21 600 000 | cached OSRM responses (re-runs cost no requests) |

## Road routing (OSRM)
[OSRM](https://project-osrm.org) (Open Source Routing Machine) computes shortest driving routes over OpenStreetMap
data. The backend uses two of its services:

| Service | When | Used for |
|---|---|---|
| `GET /table/v1/driving/{coords}?annotations=distance` | once, before solving | n×n road-distance matrix (km) fed to the solver |
| `GET /route/v1/driving/{coords}?overview=full&geometries=geojson` | once per used vehicle, after solving | street-following polyline + OSRM drive time |

- **Directional distances:** OSRM distances differ by direction (one-way streets). The solver's 2-opt / or-opt moves
  assume symmetric distances, so the matrix uses the mean of both directions (or the routable one, if only one is).
- **Time model unchanged:** travel time is still `km ÷ vehicle speed × traffic × weather`, so vehicle speeds and the
  what-if simulation keep working. OSRM's own free-flow drive time is shown per route for comparison.
- **Unroutable points** (no road connection, e.g. on an island) are reported as unassigned stops.
- **Failure handling:** a timeout, HTTP 429, network error or more than 100 locations makes the plan fall back to
  straight-line distances; `assumptions.routingFallbackReason` and the UI say why. Set `OSRM_FALLBACK=false` to get
  **502** instead.
- **Being a good citizen of the free demo server:** the backend (never the browser) calls OSRM, with an identifying
  `User-Agent`, at most one request per second, cached results, and a per-plan request cap. Credit for OSRM and
  OpenStreetMap is shown on the map and in the results, as its usage policy asks.

**Usage terms.** `router.project-osrm.org` is a free demo: fine for **personal projects and demos**, but it has
no uptime guarantee, forbids heavy use, and access can be withdrawn at any time. For anything more, self-host OSRM:
```bash
# example: India extract, MLD pipeline (needs several GB of RAM for large regions)
wget https://download.geofabrik.de/asia/india-latest.osm.pbf
docker run -t -v "${PWD}:/data" ghcr.io/project-osrm/osrm-backend osrm-extract -p /opt/car.lua /data/india-latest.osm.pbf
docker run -t -v "${PWD}:/data" ghcr.io/project-osrm/osrm-backend osrm-partition /data/india-latest.osrm
docker run -t -v "${PWD}:/data" ghcr.io/project-osrm/osrm-backend osrm-customize /data/india-latest.osrm
docker run -t -i -p 5001:5000 -v "${PWD}:/data" ghcr.io/project-osrm/osrm-backend osrm-routed --algorithm mld /data/india-latest.osrm
OSRM_BASE_URL=http://localhost:5001 OSRM_MIN_INTERVAL_MS=0 npm start   # port 5001: the API itself uses 5000
```

## Testing
```bash
cd backend && npm test     # 74 tests (OSRM is replaced by a fake server: no network needed)
cd frontend && npm test    # 5 tests (input parsing/validation, formatting)
cd frontend && npm run build
cd backend && npm run bench   # benchmarks (≈ 1–2 min); add --quick for a subset
```
The backend tests check the code against **independent references**, not against the implementation's own
assumptions:
- Dijkstra vs **Floyd–Warshall** on 30 random sparse graphs; the heap vs `Array.sort`; haversine vs known distances.
- TSP heuristics vs **brute-force optima** (8 stops: ACO + LS matched 40/40); 2-opt output verified as a true local optimum.
- CVRP vs **exhaustive search** over all assignments × permutations (7 stops, 3 vehicles, 25 instances: every
  infeasible instance is reported; 18 of 19 feasible ones solved to the proven optimum; mean gap 0.11 %).
- Plan invariants: every stop served exactly once or reported, capacities respected, depot never treated as a stop,
  reproducible for a seed.
- Metrics computed by hand: distance, ETA, service time, fuel, deadline.
- HTTP integration on a real server: 201/400/404/413/429/503/504, the `Location` header, malformed JSON, road mode,
  simulation, SSE delivery and **SSE disconnect cleanup**, and `/health` responsiveness during a 300-stop solve.
- OSRM against a fake OSRM server: unit conversion, `lng,lat` order, User-Agent, caching, request spacing, route
  chunking, error mapping (429, error codes, network, non-JSON), fallback vs 502, unroutable stops, request budget.

## Benchmarks
Machine: 2 vCPU Intel Xeon @ 2.10 GHz, Node 22.23.5. Synthetic instances: random points in a ~30 km square with demand
1–5, generated from fixed seeds. These numbers measure algorithmic quality on synthetic data; they say nothing about
real-world road distances or travel times.

### Before vs after (same instances, end-to-end)
Original: `optimizeRoute()` called in-process. New: `POST /optimize-route` over HTTP (includes validation, worker
start-up and JSON), median of 3 runs. "True km" is recomputed independently from coordinates, including depot legs.

| Locations | Original time | New time | Original true km | New km |
|---|---|---|---|---|
| 10 | 20 ms | 120 ms | 142.0 | 97.9 |
| 25 | 84 ms | 120 ms | 249.8 | 152.9 |
| 50 | 578 ms | 173 ms | 548.7 | 236.9 |
| 100 | 4 415 ms | 251 ms | 1 468.4 | 390.9 |
| 250 | **57 619 ms** (event loop blocked) | **724 ms** | 3 513.8 | 787.2 |

The original plans were also invalid at every size: the depot was assigned to a vehicle as if it were a stop,
routes started wherever the ant colony started rather than at the depot, consecutive stops alternated between
vehicles, and the reported distance left out the depot legs. The km comparison is therefore indicative, not
like-for-like.

At n = 10 the new version is slower in absolute terms (~100 ms of worker start-up plus 250 LNS iterations). That's an
accepted cost of isolating the work. Every new plan was feasible, with all stops served exactly once.

**Event-loop responsiveness** (server in its own process, `/health` polled continuously during a 250-stop solve):
in-process, 1 request answered, after 511 ms; with the worker thread, **533 requests answered, worst 15 ms**
(job 774 ms vs 581 ms in-process).

### Single-vehicle TSP (mean of 3 seeds; gap vs the best tour any method found)

| n | NN | NN + 2-opt | NN + 2-opt + or-opt | ACO only | ACO + local search |
|---|---|---|---|---|---|
| 10 | 14.1 % · 0.0 ms | 0.0 % · 0.0 ms | 0.0 % · 0.0 ms | 0.0 % · 3.4 ms | 0.0 % · 2.9 ms (exact optimum, brute force 918 ms) |
| 25 | 13.6 % | 3.2 % | 0.7 % · 0.1 ms | 0.6 % · 11 ms | **0.0 %** · 9 ms |
| 50 | 18.5 % | 8.0 % | 4.1 % · 0.6 ms | 6.7 % · 45 ms | **0.0 %** · 42 ms |
| 100 | 23.1 % | 7.0 % | 4.3 % · 2.9 ms | 23.1 % · 53 ms | **0.0 %** · 333 ms |
| 250 | 25.7 % | 6.3 % | 3.6 % · 40 ms | 25.7 % · 242 ms | **0.0 %** · 3 898 ms |

Takeaways: ACO without local search stops improving on its nearest-neighbour seed by n ≥ 100. ACO with local search
gives the shortest tours, but at 10–100× the time of 2-opt + or-opt.

### CVRP (heterogeneous fleet, capacity 40, ~15 % spare capacity, deadline 8 h, time factor 1.155; mean of 3 seeds)

| n | Giant tour + greedy split (baseline) | Regret insertion only | **Default (regret + LS + LNS)** | Default + ACO polish |
|---|---|---|---|---|
| 10 | 83.6 km · 0 ms | 83.6 km · 0 ms | 83.6 km · 22 ms | 83.6 km · 14 ms |
| 25 | 157.6 km | 152.4 km | **141.5 km** · 23 ms | 141.5 km |
| 50 | 253.0 km | 250.8 km | **226.7 km** · 86 ms | 226.7 km |
| 100 | 422.9 km | 411.3 km | **368.5 km** · 185 ms | 368.5 km |
| 250 | 853.2 km · 19.7 vehicles | 866.9 km · 19 vehicles | **800.1 km** · 19 vehicles · 755 ms | 800.1 km |

Every method served all stops with no late stops on these instances. The default is 6–13 % shorter than the baseline
for n ≥ 25. ACO polishing produced **no gain** here, because routes are only ~12 stops long and already locally
optimal. That is why ACO is opt-in, intended for long single-vehicle routes (for example, 299 stops on one vehicle:
395.7 km with ACO vs 398.5 km without, both within the 2 s budget).

Memory: one 300-location solve grows the heap by ~16 MB (including the 300×300 matrix); the API process measured
~74 MB RSS after the full end-to-end benchmark.

## Design decisions and trade-offs
- **Regret insertion + LNS instead of "solve one TSP, then split":** splitting one tour ignores capacities and vehicle
  differences; the original even interleaved stops between vehicles. Regret insertion handles a limited,
  heterogeneous fleet and deadlines directly; LNS adds most of the quality (see the CVRP table).
- **Clarke–Wright savings considered, not used:** it assumes identical, unlimited vehicles; adapting it to a mixed,
  limited fleet adds complexity without an advantage over regret insertion + LNS here.
- **Fixed LNS iteration count + time cap:** a run that completes its 250 iterations is reproducible for a seed. Large
  instances with tight deadlines (late stops make every move check more expensive), or one vehicle with ~300 stops,
  can hit the 2 s cap first. The plan is still valid, but it then depends on machine speed. The response says so with
  `solver.stoppedBy: "time-limit"` and `solver.deterministic: false`, and the UI shows a note.
- **Worker threads:** they cost ~100–190 ms per job but keep the API responsive and allow a hard timeout. A persistent
  worker pool would remove the start-up cost; it wasn't worth the complexity at this scale.
- **Traffic/weather scale time, not distance:** distance is physical; conditions change speed. `/simulate-traffic`
  answers "what happens to *this* plan?" by re-timing it with its stop order unchanged (service time is not scaled).
  Without a deadline that order stays distance-optimal. With a deadline, re-optimising under the new factors (call
  `/optimize-route` again) can reduce late stops. The response and the UI say this.
- **Deadline is soft:** delivering late is usually preferable to not delivering. Late stops are planned, flagged, and
  make `feasible` false, and the solver minimises their number before cost.
- **No database, Redis or queue:** there is no persistence requirement; plans live in a bounded LRU + TTL store and are
  lost on restart.
- **Hand-written validation, CORS, headers and rate limit** (each < 100 lines) instead of zod / cors / helmet /
  express-rate-limit: a smaller dependency and supply-chain footprint.

## AI capability assessment
| Technique | Category | Used |
|---|---|---|
| Dijkstra, haversine | classical algorithms | yes |
| Regret insertion, 2-opt, or-opt, relocate/swap | constructive and local-search heuristics | yes |
| Large Neighbourhood Search | metaheuristic | yes (default) |
| Ant Colony Optimization (MMAS) | swarm intelligence / computational intelligence | yes (opt-in) |
| Machine learning (training on data, prediction) | ML | **no** |

ACO is legitimately "nature-inspired computational intelligence", but this project doesn't learn or predict anything.
A predictive traffic model was **deliberately not added**: there is no traffic dataset to train or evaluate one on, and
accuracy measured on synthetic data would prove nothing. A fair description: *a heuristic-optimization route planner*.

## Deployment
Designed for a small VM (1 vCPU / 512 MB): the API measured ~74 MB RSS, and each worker job adds tens of MB while it runs.
1. `cd frontend && npm ci && VITE_API_BASE_URL=https://api.example.com npm run build` → static files in `frontend/dist/`.
2. Serve `dist/` with any static file server or CDN (nginx, Caddy, S3 + CloudFront…).
3. `cd backend && npm ci --omit=dev && NODE_ENV=production CORS_ORIGINS=https://app.example.com TRUST_PROXY=true npm start`
   under a process manager (systemd, pm2) or a container. Graceful shutdown on SIGTERM stops accepting connections,
   ends SSE streams, and terminates workers; in-flight jobs receive 503.
4. In a reverse proxy, disable buffering for `/events` (`proxy_buffering off;` in nginx; the server also sends
   `X-Accel-Buffering: no`) and set the read timeout above the 25 s heartbeat.
5. Keep **one** backend instance, or use sticky sessions: plans, rate limits and SSE clients live in process memory.

## Known limitations
- Road routing depends on the public OSRM demo server unless you self-host it: it can be slow, rate-limited or down
  (the app then falls back to straight-line distances), and OSRM is limited here to 100 locations per plan.
- OSRM distances are averaged over both directions for the solver; travel times use vehicle speeds, not OSRM durations.
- Straight-line distances underestimate real road distances (typically by 20–40 % in cities).
- Traffic and weather are user-supplied multipliers, not live data, and they apply uniformly to all legs.
- One depot; a single deadline for all stops (no per-stop time windows); no driver shift limits; undirected roads only.
- Heuristic: good, reproducible plans, but no optimality guarantee for anything beyond tiny instances.
- In-memory state: plans, rate limits and SSE clients are per process and lost on restart.
- Cancelling in the UI aborts the HTTP request; the server-side job still runs to completion (bounded by the timeout).
- Frontend component rendering is verified by the production build and a manual / headless-browser run, not by
  automated component tests (pure UI logic is unit-tested).
- Map tiles come from the public OpenStreetMap tile servers; heavy production use should use a tile provider
  ([OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/)).

See [AUDIT.md](AUDIT.md) for the original audit, [PROGRESS.md](PROGRESS.md) for the change log, and
[INTERVIEW_GUIDE.md](INTERVIEW_GUIDE.md) for an explanation-oriented walkthrough.
