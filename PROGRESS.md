# Progress Log

Working copy built in a cloud workspace from the user's folder and written back on completion.
The original snapshot is kept separately for diffing (the project has no `.git` directory).

## Done
- [x] Baseline: `npm ci` both packages; original 3 backend tests pass; frontend builds (295 kB JS).
- [x] Baseline benchmark of the original optimizer (README → Benchmarks → "Before vs after").
- [x] Reproduced all Critical/High findings (AUDIT.md).
- [x] Algorithms: distance matrix (straight-line, or Dijkstra over an optional road network), TSP operators
      (NN, 2-opt, or-opt, MAX-MIN ACO with time budget), CVRP solver (regret-2 insertion, capacity repair,
      relocate/swap/2-opt/or-opt, seeded LNS with record-to-record acceptance), single metrics evaluator.
- [x] Backend: validation (400 with field list), central error handler (400/404/413/429/503/504), config module,
      security headers, configurable CORS, per-IP rate limit, worker-thread jobs with timeout and concurrency cap,
      LRU+TTL route store, SSE hub (heartbeat, client cap, cleanup), graceful shutdown, request log.
- [x] Removed: A*, adjacency-list "graph", unbounded result cache, `routes/` folder (routes now in `app.js`).
- [x] `data/sample-data.json` updated to the new request format and used as the README `curl` example.
- [x] `npm audit fix` (lockfile only) — backend 0 vulnerabilities.
- [x] Backend tests: 63 passing (unit + brute-force references + HTTP/SSE integration).
- [x] Frontend: per-vehicle map, validation, loading/error/infeasible states, SSE status, what-if panel; 5 lib tests; build OK.
- [x] README, INTERVIEW_GUIDE.md.
- [x] Independent review: 8 issues confirmed and fixed (see AUDIT.md → Independent review); lint clean; XSS fix verified in browser.
- [x] Benchmarks: `npm run bench` (TSP + CVRP tables) — results copied into README.

## Pending
- none

## Completed last
- [x] Files copied back to the user's folder (58 files verified by checksum); 10 superseded files deleted with permission.
- [x] Re-verified on the user's machine from a clean copy: backend 63/63, frontend 5/5, production build OK.

## OSRM road routing (2026-12-14)
- [x] `services/osrmClient.js`: `/table` + `/route`, identifying User-Agent, 1 req/s throttle, LRU+TTL cache, timeouts,
      route chunking (≤ 100 waypoints), every failure mapped to `OsrmError`.
- [x] `services/routingService.js`: OSRM matrix before the solve (main thread; worker stays pure), symmetrised;
      road geometry after the solve with a per-plan request budget; fallback to straight-line (or 502 if disabled).
- [x] `options.distanceModel: "straight-line" | "osrm"` (API default straight-line; UI default osrm); `osrm` + `roads` → 400.
- [x] UI: "Distances" selector, fallback warning, OSRM drive time per route, OSRM attribution on the map.
- [x] Tests: backend 74 pass (11 new, fake OSRM server, offline); frontend 5 pass; production build OK.

## Decisions
- D10 OSRM is called by the backend only (one place to throttle/cache, User-Agent can be set, no CORS issues).
- D11 OSRM matrix is symmetrised (mean of directions) because 2-opt/or-opt assume symmetry; travel time keeps the
      speed-based model so traffic/weather simulation is unchanged.
- D1 Traffic/weather scale travel *time* only; distances remain kilometres; fuel = km × cost/km.
- D2 Depot = `depotId` if given, else the first location. Depot demand forced to 0.
- D3 Dijkstra kept only for optional sparse road networks (`roads`); A* removed (redundant on a complete metric graph).
- D4 No new runtime dependencies (validation, CORS, headers, rate limit hand-written).
- D5 Default routing = local search + LNS. ACO is opt-in (`options.algorithm: "aco"`): measured no gain on
     multi-vehicle routes (~12 stops each); 0.7–4 % shorter tours on long single-vehicle routes at 10–100× time.
- D6 LNS uses a fixed iteration count (250); a run is reproducible when it finishes inside the 2 s cap. Large instances
     with tight deadlines can hit the cap: reported as `solver.deterministic: false`.
- D7 Every optimization runs in a short-lived worker thread: hard timeout via `terminate()`, main loop stays
     responsive (/health < 200 ms during a 300-stop solve — asserted in tests). Cost: ~30–60 ms worker start-up.
- D8 Deadline = latest allowed arrival at any delivery (hours from departure). Soft: late stops are still planned
     and reported; plan `feasible` = no unassigned stops and no late stops.
- D9 `/simulate-traffic` re-times a stored plan (order unchanged) — a what-if for an already-dispatched plan; with a
     deadline, re-optimising may reduce lateness (stated in the response).

## Test results (latest)
- Backend `npm test`: 74 pass, 0 fail (after OSRM). Frontend `npm test`: 5 pass. `npm run build` OK. ESLint (one-off, recommended + react-hooks): clean.
- `npm audit`: 0 vulnerabilities in both packages (after lockfile-only `npm audit fix`).
- Solver quality vs exhaustive search: TSP k=8 — ACO+LS optimal 40/40; CVRP 7 stops/3 vehicles — 18/19 feasible
  instances optimal, mean gap 0.11 %, worst 2.1 %; infeasible instances correctly reported.

## Blockers
- The Linux shell on the user's computer was still downloading at start; all work is done in the cloud workspace and
  files are copied back with the device file bridge.
