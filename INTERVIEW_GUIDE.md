# Interview Guide — Smart Route & Resource Optimizer

Everything here describes the code as it is now. Numbers come from `npm test`, `npm run bench`, and the measurements in
the README (2 vCPU Xeon, Node 22).

---

## 30-second introduction
"It's a full-stack vehicle-routing optimizer. You give it a depot, delivery stops with demand, and a fleet with
different capacities, speeds and fuel costs. It decides which vehicle serves which stop and in what order, minimising
distance or fuel cost, and it reports anything it can't satisfy: stops that don't fit, or late deliveries. The backend
is Node and Express. The solver uses regret insertion, local search and Large Neighbourhood Search, with optional Ant
Colony Optimization, and it runs in a worker thread so the API stays responsive. The React and Leaflet frontend draws
each vehicle's route. I inherited a version that hung on bad input and took 58 seconds for 250 stops; I rebuilt it so
250 stops take under a second, the results are validated against brute-force optima, and there are 68 automated tests."

## Two-minute explanation
- **Problem:** a Capacitated Vehicle Routing Problem (CVRP). Every route starts and ends at a depot; each vehicle has a
  capacity; there's an optional deadline and a service time per stop. CVRP is NP-hard, so beyond tiny instances I use
  heuristics and say so: no optimality claims.
- **Pipeline:** validate the input, then build a distance matrix. By default it's great-circle distance; if the
  client sends road segments, I run Dijkstra from every location instead. Then the solver runs:
  1. regret-2 insertion, which places the stops with the most to lose first;
  2. a capacity repair step;
  3. local search (2-opt, or-opt, relocate, swap);
  4. 250 iterations of ruin-and-recreate LNS with a seeded RNG, reproducible whenever the run finishes inside its
     2 s cap (the response reports `deterministic`).
  ACO can re-sequence routes as an option.
- **Honest metrics:** one function, `evaluateRoute`, computes distance, arrival times, fuel and deadline status, so
  what's displayed is exactly what was optimised. Traffic and weather multiply travel time only.
- **Engineering:** strict validation (400 with every field error), input caps, a worker thread with a hard timeout
  (504) and a concurrency cap (503), a per-IP rate limit (429), a bounded LRU + TTL plan store, and an SSE hub with
  heartbeat, client cap, cleanup and graceful shutdown.
- **Evidence:** on 25 tiny instances compared against exhaustive search, 18 of the 19 feasible ones are solved to the
  proven optimum (mean gap 0.11 %), and infeasible ones are always reported. On 250 stops the result is 6 % shorter
  than a giant-tour-split baseline and takes about 0.7 s end-to-end.

## Architecture and request lifecycle
```
Browser (React)                                      Node.js process
OptimizerForm ──validate locally──► fetch POST ──► security headers → CORS → express.json(256kb) → rateLimit
                                                    → controller.optimize
                                                        validateOptimizeRequest  (400 on any error)
                                                        JobRunner.run            (503 if busy)
                                                          └─ new Worker(optimizerWorker.js)   (504 + terminate on timeout)
                                                               planRoutes: matrix → solveVrp → evaluateRoute → paths
                                                        RouteStore.set(id, {input, result, legs})
                                                        EventHub.broadcast('route-optimized', summary)
◄──────────── 201 JSON plan + Location: /routes/:id ◄──┘
RouteMap draws a polyline per vehicle (numbered markers), ResultsPanel shows metrics and violations,
EventSource('/events') updates the live panel; /simulate-traffic re-times the stored plan.
```

## Every important algorithm, in one breath each
- **Haversine:** great-circle distance on a sphere; inputs clamped so `asin` never sees values > 1. It's a lower bound
  on road distance.
- **Binary min-heap:** array-backed; parent of i is (i−1)/2; push and pop are O(log n). Dijkstra uses lazy deletion
  (stale entries are skipped when popped) instead of decrease-key.
- **Dijkstra:** settles nodes in order of distance; correct only with non-negative weights, which the code enforces.
  It's used only when road segments are supplied; one run per location builds the all-pairs matrix plus predecessor
  arrays for drawing paths.
- **Nearest neighbour:** greedy O(k²) construction; typically 14–26 % above the best tour in my benchmarks.
- **2-opt:** remove two edges and reconnect by reversing the segment between them; repeat while it improves.
  O(k²) per pass.
- **Or-opt:** move a chain of 1–3 stops to another position, in either orientation; this catches moves 2-opt can't
  make cheaply.
- **Regret-2 insertion:** regret = (second-best insertion cost) − (best). The stop with the highest regret goes first,
  because waiting would cost it the most. Costs are cached per (stop, vehicle), so after an insertion only that
  vehicle's column is recomputed.
- **Relocate / swap:** move one stop to another vehicle, or exchange two stops between vehicles, when capacity allows
  and the lexicographic score improves.
- **LNS (ruin & recreate):** remove 2–20 stops (a geographic cluster or a random sample), reinsert them with noisy
  regret insertion, and run local search. Acceptance uses record-to-record travel, with a threshold that shrinks from
  3 % to 0, and the best plan seen is kept.
- **MAX–MIN Ant System:** probabilistic tour construction using pheromone^α × (1/d)^β; evaporation (1 − ρ); deposits
  only from the iteration-best or best-so-far ant; τ clamped to [τmin, τmax]; plus 2-opt and or-opt on the
  iteration-best tour.

## Why each technology
| Choice | Reason |
|---|---|
| Express 5 | minimal, familiar, async errors propagate to the error handler |
| `worker_threads` | the solver is CPU-bound; measured `/health` blocking of 511 ms in-process vs 15 ms worst case with a worker |
| SSE, not WebSocket | updates go only server → client; plain HTTP; automatic browser reconnect; no extra library |
| In-memory LRU + TTL | no persistence requirement; bounded memory; zero operations work |
| Leaflet directly | ~40 lines of imperative code; no React wrapper dependency |
| `node:test` | zero test dependencies, for both backend and frontend logic |
| Hand-written validation | small schema; avoids the largest would-be dependency; collects all errors at once |

## Difficult problems and how I solved them
0. **An independent review found eight issues I'd missed.** These included a tooltip XSS, an overstated
   determinism claim, and a stale simulation response. I fixed each one, added regression tests, and re-verified
   in a browser.
1. **Server hang on `trafficFactor: -1`.** Negative edge weights on an undirected graph form negative cycles, and A*
   never terminated. Fix: validate factors to [0.5, 5], and stop using factors on graph weights at all (they scale
   time).
2. **58 s for 250 stops on the main thread.** A profile showed ACO (2n ants × 80 iterations × n²) taking 90 % of the
   time. I replaced the pipeline with O(n²)-per-pass heuristics, made ACO opt-in and time-bounded, and moved solving
   into a worker with a hard timeout.
3. **Stops silently disappeared** when capacity ran out. Now every stop is either served or listed in `unassigned`
   with a reason, and a test asserts the union of the two is exactly the input.
4. **A feasible exact-fit packing was missed** (demand 24 = capacity 24). Brute force proved a solution existed. I
   added a capacity repair step, and LNS with noisy recreate plus a larger ruin size for small instances; the case
   is now a regression test.
5. **LNS was too slow at 250 stops** (3 s). A profile showed relocate and swap rescanning every route pair. "Dirty
   route" tracking (only re-examine pairs involving a changed route) plus skipping moves that can't improve brought
   it to about 0.6 s with identical results.
6. **Measuring event-loop blocking correctly.** My first measurement put client and server in the same process, so
   the client's own timer was blocked too and the problem looked invisible. I re-measured with the server in a
   separate process.

## Scalability and performance trade-offs
- Memory is O(n²) for the matrix: 300 locations ≈ 0.7 MB of floats; one solve grows the heap ~16 MB.
- Inputs are capped (300 locations, 50 vehicles, 5000 roads, 256 kB body) to bound CPU per request.
- Workers cost ~100–190 ms per job; a persistent pool would remove that but adds lifecycle complexity.
- State is per process (plans, rate limits, SSE clients), so scaling horizontally needs sticky sessions or a shared
  store such as Redis. Deliberately not built: there is no requirement yet.
- Beyond a few hundred stops you'd use decomposition (cluster, then route) or a dedicated solver (OR-Tools, LKH-3).

## Interview questions and answers

**Algorithms & correctness**
1. *Why is CVRP solved heuristically?* It's NP-hard: exact methods (branch-and-cut) blow up quickly. Heuristics give
   good plans in milliseconds; I measure the gap against brute force on small instances.
2. *Why did you remove A\*?* The graph was complete with straight-line weights, so the shortest path is always the
   direct edge. With road data I need all pairs, and n Dijkstra runs beat n² A* queries.
3. *Is haversine an admissible A\* heuristic?* Yes, if the edge weights are road distances ≥ straight-line distance.
   It wasn't admissible in the original code, because traffic factors below 1 shrank edges below the straight line.
   Moot now that A* is gone.
4. *What breaks Dijkstra?* Negative edge weights. The code throws on them, and validation makes them impossible.
5. *Why lazy deletion instead of decrease-key?* JS has no indexed heap; pushing duplicates and skipping settled nodes
   keeps O((V+E) log V) with simpler code.
6. *How do you know 2-opt is implemented correctly?* A test tries every possible segment reversal on the output and
   asserts none is shorter, which is the definition of a 2-opt local optimum.
7. *What's regret insertion and why use it?* Insert the stop whose best and second-best options differ most. Greedy
   cheapest insertion strands "awkward" stops once vehicles fill up; regret prioritises them.
8. *Why LNS on top of local search?* Local search gets stuck in local optima. Ruin & recreate makes big jumps:
   −6 to −13 % distance vs the baseline in my benchmarks, and it's what found exact-fit packings.
9. *How is the result reproducible if LNS is random?* A seeded Mulberry32 RNG and a fixed iteration count (250). But
   there's also a 2 s safety cap, and an independent review showed large instances with tight deadlines can hit it.
   Then the plan depends on machine speed, so the API reports `deterministic: false` rather than over-claiming.
10. *How do you compare two solutions?* Lexicographically: fewer unassigned stops, then fewer late stops, then lower
    cost. A cheaper plan that drops a delivery never wins.
11. *How do you test solution quality?* Exhaustive CVRP (all assignments × permutations) on 7-stop instances: 18 of 19
    feasible instances solved optimally, mean gap 0.11 %, worst 2.1 %; infeasible instances must report unassigned stops.
12. *Explain MAX–MIN Ant System.* Ants build tours probabilistically from pheromone and inverse distance; pheromone
    evaporates; only the best ant deposits; pheromone is bounded so probabilities never collapse to 0 or blow up.
13. *How did you prevent NaN or division by zero in ACO?* Distances are floored at 1 m for η, τ is clamped to a
    positive minimum, and there's a fallback to the nearest unvisited stop if the weights are ever degenerate.
14. *Did ACO beat simpler methods?* On long single routes, yes: ACO + local search was 3–4 % shorter than
    2-opt + or-opt at n ≥ 100, at 10–100× the time. On multi-vehicle routes (~12 stops) the gain was zero, so it's opt-in.
15. *Is ACO "AI"?* It's swarm intelligence, a nature-inspired metaheuristic. It doesn't learn from data, so I don't
    call the project machine learning.

**Modelling**
16. *How are traffic and weather modelled?* As user-supplied multipliers on travel time, range 0.5–5, labelled as
    simulated. They don't change distance or fuel.
17. *Why doesn't `/simulate-traffic` re-optimise?* It answers "what happens to the plan I already dispatched?", so it
    keeps the order. Without a deadline that order stays distance-optimal under a uniform multiplier. With a deadline
    it may not be (lateness changes), so the response says re-optimising may reduce late stops. My first version
    claimed otherwise, and the review caught it.
18. *What does the deadline mean?* The latest allowed arrival at any stop, in hours after departure. It's soft: late
    stops are planned and flagged, and the solver minimises their count before cost.
19. *What happens when the fleet is too small?* The overflow stops come back in `unassigned` with a reason, and
    `feasible` is false.
20. *How is fuel cost computed?* km × `fuelCostPerKm` per vehicle; objective `cost` minimises the sum; objective
    `distance` minimises km.
21. *Why is the depot's demand forced to 0?* The depot isn't a delivery. The original code counted it as a stop and
    consumed capacity with it.

**Backend engineering**
22. *How do you stop computational DoS?* Input caps, a body size limit, a per-IP rate limit, a concurrency cap (503),
    a solver time budget, and a hard worker kill (504).
23. *Why worker threads instead of the cluster module?* The problem is one CPU-heavy request blocking the event loop;
    a worker isolates that request and can be terminated. Cluster processes would each still block.
24. *How do errors reach the client?* Controllers throw an `HttpError`; Express 5 forwards async errors; one handler
    maps them (400/404/413/429/503/504/500) and never leaks stack traces.
25. *How is the route store bounded?* A `Map` used as an LRU (re-inserted on read) plus a TTL; it evicts from the
    oldest end. A test inserts 10 000 plans and checks the size stays at the cap.
26. *How do you keep SSE connections from leaking?* Remove clients on `close`/`error`, never write to ended responses,
    cap the client count, send a heartbeat comment every 25 s, and close everything on SIGTERM. A test asserts the
    client count returns to 0 after disconnect.
27. *Why is CORS `*` acceptable?* The API uses no cookies or credentials, so there's nothing for a malicious origin to
    ride on. It's configurable via `CORS_ORIGINS`.
28. *What security headers do you set?* `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a
    restrictive CSP for API responses, and `x-powered-by` removed.

**Frontend**
29. *How do you avoid XSS on the map?* Popups, markers and tooltips are built with DOM APIs and `textContent`,
    because names are user input. Leaflet treats string content as HTML; a review found one tooltip that was passed a
    string, and a headless-browser test confirmed the fix (an `<img onerror>` payload now renders as text).
30. *How do you prevent duplicate submissions?* The button is disabled while loading, the submit handler returns
    early, and a new request aborts the previous one through `AbortController`.
31. *How does the UI handle a lost backend?* `fetch` network errors become a clear message, non-JSON error bodies are
    handled, and the SSE status shows Connecting / Live / Reconnecting (EventSource retries automatically).
32. *How do you test the frontend without a heavy test stack?* Parsing, validation and formatting are pure functions
    in `src/lib`, tested with `node:test`; rendering was verified with a production build and a headless-browser run.

**Process**
33. *How did you avoid fooling yourself with benchmarks?* Fixed seeds, identical instances for every method, medians,
    independently recomputed distances, and brute-force optima as ground truth. I also caught and corrected two of my
    own mistakes: a quality script that counted infeasible instances as "optimal", and an event-loop test that was
    measuring itself.
34. *What would you do next?* Per-stop time windows (VRPTW), a persistent worker pool, a real routing engine (OSRM) for
    road distances, and component tests if the UI grows.

## Honest limitations and future improvements
- Straight-line distances by default (typically 20–40 % below road distance in cities); no external routing engine.
- One depot, one global deadline, no per-stop time windows, no driver hours, undirected roads.
- Single-process state; horizontal scaling needs shared storage or sticky sessions.
- Heuristic: strong on the tested instances, but no optimality guarantee.
- Future work: VRPTW, a worker pool, OSRM integration, a persistent plan store if users need history. A learned travel-
  time model only once real trip data exists to train and evaluate it.
