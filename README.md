# Tomato Live

Express API and BullMQ worker for real-time food delivery dispatch. Use Node.js 22.13+ and npm.

## Repository layout

- `client/` contains the Vite frontend with four connected evaluation roles and an offline preview.
- `server/` contains the Express API, BullMQ worker, Prisma migrations and backend tests.

## Hosted checks

[Service readiness](https://tomato-live-om.onrender.com/ready) checks PostgreSQL and Redis. [GitHub Actions](https://github.com/upadhyayom1/Tomato/actions/workflows/readiness.yml) requests this endpoint on a five-minute schedule, retries once, and fails if either dependency is down. The workflow also supports manual runs. Scheduled jobs can be delayed. Render free instances can still restart or sleep.

To check the hosted API from `server/`, set the deployment's payment secret in the ignored `.env` and run the following. These commands create persistent test orders. Isolate runs in the same city by waiting at least 60 seconds for previous riders to go offline.

```sh
node --env-file=.env scripts/check-live.js https://tomato-live-om.onrender.com
npm run simulate -- --url https://tomato-live-om.onrender.com --profile burst --poll-ms 2000 --max-drain-ms 90000
```

The first command verifies payment gating, replay rejection, a four-way acceptance race, two distinct tracking estimates, support and delivery. The second schedules 300 orders over 120 seconds. It measures when a rider observes an offer, including the polling delay. GPS runs independently on a five-second timer. The client reports duplicate successful assignments, peak rider load, response status counts and per-endpoint latency. Database invariant tests are in `server/tests/integration/dispatch-races-pg.test.js`.

### Hosted result on 27 December 2026 IST

On [revision 9d4ae99](https://github.com/upadhyayom1/Tomato/commit/9d4ae9977388a6c3f065ddc655b016aa76e4ad01) the burst above completed 300 of 300 simulated deliveries with 100 moving riders. The client saw 300 distinct accepted orders, no duplicate successes, a peak of two active orders per rider, and zero 5xx or network failures across 9,313 measured requests. Two intentional conflicts returned 409. The SSE request was measured separately.

| Measured from the READY response | Median | 95th percentile |
| --- | ---: | ---: |
| First offer seen by the rider | 2.97 s | 4.73 s |
| Simulated delivery confirmed | 5.75 s | 7.94 s |

The 120-second arrival window took 127.07 seconds including setup and the last READY response. Remaining deliveries took another 4.84 seconds. These are client measurements with short simulated pickup and delivery delays. They include network time and polling. This run measures one workload and cannot establish long-term uptime.

## Frontend

From the repository root, run the client independently.

```sh
cd client
npm ci
npm run dev
```

[Open the hosted app](https://tomato-live-om.onrender.com/) · [API reference](https://tomato-live-om.onrender.com/docs) · [Hosted checks](#hosted-checks)

The default screen creates evaluation accounts and persists orders through Express.
Switch roles in one tab to pay, prepare, accept and deliver. The admin console requires a private admin JWT.
React and TypeScript render the storefront and role dashboards. Leaflet displays OpenStreetMap tiles.
The connected map requests `GET /api/orders/:id/route` for a street route. With `?leg=pickup` it routes from the assigned rider’s fresh GPS position to the kitchen while READY. The server sends the relevant rider, pickup or drop-off coordinates to the [FOSSGIS OSRM service](https://routing.openstreetmap.de/about.html) using its car profile. Use fictional locations for evaluation. The single-instance cache holds up to 200 routes for an hour, and routing requests are limited to one per 1.1 seconds. Configure OSRM_BASE_URL for a dedicated routing server at scale. A dashed line indicates an unavailable route. The simulated rider holds position while routing loads, rides to pickup over 20–45 seconds, then waits for confirmation. The restaurant uses pickup_eta_seconds from tracking until pickup and the customer ETA afterward. The 90-second delivery simulation runs faster than the speed used for real-world ETA. After pickup the last delivery stop uses remaining road distance for ETA when near the route. Multiple pending stops use the existing batching estimate. Simulated GPS travels through the real tracking stream.
The UI requests the extended test menu via `/api/eval/actors?menu=storefront` and server deadlines via `/api/riders/:id/offers?expiry=true`. Both are opt-in.
Set `VITE_API_BASE_URL=/api` and `VITE_DEMO_MODE=false` for a same-origin evaluation build. Live sessions are tab-scoped and admin credentials stay in memory.
Open `/?preview` for the separate sample tour with browser-local orders.

Vite proxies /api to http://localhost:3000 by default. Set TOMATO_API_URL to point it at the evaluation service.
Run `npm test` and `npm run build` in client/. The combined service serves client/dist and runs the API and worker with `cd server && node src/combined.js`.

## Backend setup

Run all backend commands from `server/`. Set the working directory for both the API and worker deployments to `server/`.

```sh
cd server
```

Copy `.env.example` to `.env` and fill in `DATABASE_URL`, `DIRECT_URL` (for migrations), and `REDIS_URL`.

```sh
npm ci
npm run db:generate
npm test
npm start
```

Run the worker in a second terminal:

```sh
npm run worker
```

Use `npm run dev` and `npm run worker:dev` for watch mode. In production (`NODE_ENV=production`), `REDIS_URL` must use `rediss://` (TLS 1.2+ with certificate verification enabled).

## Environment variables

- `PORT`: HTTP port for the API (`1`–`65535`).
- `NODE_ENV`: `development` (default), `test`, or `production`.
- `DATABASE_URL`: PostgreSQL connection string (Neon pooled URL at runtime).
- `DIRECT_URL`: Direct PostgreSQL connection string used only by Prisma CLI migrations (`npm run db:migrate`).
- `REDIS_URL`: Native Redis protocol URL (`redis://` locally, `rediss://` in production). A REST-only token is insufficient for BullMQ.
- `DB_POOL_MAX`: Optional `pg.Pool` max connections per process (default `5`, range `1`–`50`).
- `WORKER_CONCURRENCY`: Optional BullMQ worker concurrency (default `5`, range `1`–`100`).
- `JWT_SECRET`: Secret used to sign and verify HS256 JWTs (minimum 32 characters).
- `JWT_ISSUER`: Optional JWT `iss` claim (default `tomato-live`).
- `JWT_AUDIENCE`: Optional JWT `aud` claim (default `tomato-live-api`).
- `JWT_TTL_SECONDS`: Optional JWT lifetime in seconds (default `3600`, range `60`–`86400`).
- `PAYMENT_WEBHOOK_SECRET`: Shared HMAC-SHA256 secret used to verify `POST /api/payments/webhook`.
- `PAYMENT_WEBHOOK_TOLERANCE_SECONDS`: Optional webhook signature freshness window in seconds (default `300`, range `30`–`3600`).
- `ENABLE_EVAL_ACTORS`: `true` or `false` (default `false`). Must be `true` only on evaluation deployments to mount `POST /api/eval/actors`.
- `SURGE_ENABLED`: `true` or `false` (default `false`). Enables surge-aware search radius expansion in the dispatch worker.
- `TRUST_PROXY`: Explicit Express `trust proxy` configuration for IP-scoped rate limiting (`false` default, integer hop count `0`–`10`, `loopback`, `linklocal`, or `uniquelocal`). Bare `true` is rejected.

## Evaluation actors and menu discovery

When `ENABLE_EVAL_ACTORS=true`, `POST /api/eval/actors` creates independent riders, nearby restaurants (with seeded menu items), and customers, returning exact shapes `{ riders: [{ id, token, capacity }], restaurants: [{ id, token }], customers: [{ id, token }] }`. It never mints admin tokens and never inserts riders into Redis GEO—riders must send a real location ping to become available. When disabled, the route is not mounted (`404 NOT_FOUND`).

```sh
curl -X POST http://localhost:3000/api/eval/actors \
  -H 'Content-Type: application/json' \
  -d '{"riders":1,"restaurants":1,"customers":1,"near":{"lat":28.61,"lng":77.21},"rider_capacity":2}'
```

Discover seeded menu item IDs and server-owned prices (currency `INR`, integer minor units / paise) via `GET /api/restaurants/:id/menu`.

## Orders

- `POST /api/orders` (customer JWT + required `Idempotency-Key` header, 1–255 chars): computes totals from database menu prices (never trusting client prices), combines duplicate menu lines, rejects mixed restaurants and `Int` overflow, and atomically writes `Order` (`PLACED`), `OrderItem` price snapshots, initial `StatusChange`, `Payment` (`PENDING`), and `IdempotencyRecord` (scoped per customer/key with a SHA-256 fingerprint of normalized intent). Matching retries return the saved `201` creation response with `Idempotency-Replayed: true` even after status or menu price changes; conflicting payloads return `409 IDEMPOTENCY_KEY_REUSED`. Concurrent duplicates are resolved by the `(customerId, key)` primary key after rolling back the losing transaction.
- `GET /api/orders/:id` (owning customer, owning restaurant, actively assigned rider, or admin): scopes the database query by actor identity, returns `403` for unauthorized access to an existing order or `404` when absent, and restricts fields by role (`customer_id` is admin-only; `payment_status` is hidden from riders).
- `POST /api/orders/:id/status`: locks `Order` (`FOR UPDATE`), checks ownership/assignment and explicit transition rules, writes `StatusChange` and an `OutboxEvent` (`ORDER_READY` for `READY`, `ORDER_STATUS_CHANGED` otherwise) in the same transaction with no synchronous dispatch.
  - `PLACED → ACCEPTED`: owning restaurant only, requires `Payment.status = SUCCEEDED` (`409 PAYMENT_REQUIRED` if unpaid).
  - `ACCEPTED → READY`: owning restaurant only.
  - `READY → PICKED_UP → DELIVERED`: actively assigned rider only.
  - Cancellation: customer while `PLACED`; owning restaurant while `PLACED` or `ACCEPTED`; admin while `PLACED`, `ACCEPTED`, or `READY`. `DELIVERED` and `CANCELLED` are terminal.

## Payment webhooks

`POST /api/payments/webhook` reads exact raw `application/json` bytes before global JSON parsing and verifies `X-Signature: t=<unix seconds>,v1=<hex>` using `HMAC-SHA256(PAYMENT_WEBHOOK_SECRET, "${t}.${rawBody}")` with equal-length timing-safe comparison and a `±300s` default freshness window (`PAYMENT_WEBHOOK_TOLERANCE_SECONDS`).

For valid `payment.succeeded` events, it locks `Order` then `Payment`, rejects mismatched amounts (`400 PAYMENT_AMOUNT_MISMATCH`), duplicate event IDs (`409 DUPLICATE_PAYMENT_EVENT`), already-succeeded payments (`409 PAYMENT_ALREADY_SUCCEEDED`), and non-`PLACED` orders (`409 ORDER_NOT_PAYABLE`). Recording the event and marking `Payment.status = SUCCEEDED` happen atomically while leaving `Order.status` as `PLACED`.

## Live rider locations

- `POST /api/riders/:id/location` (same rider JWT): validates `lat` within Redis GEO Web Mercator bounds (`[-85.05112878, 85.05112878]`) and `lng` within `[-180, 180]`, then runs an atomic Lua script updating `riders:{city}:geo` (`GEOADD` in `lng, lat` order), `riders:{city}:seen` (`ZADD` server time in ms), and publishing to `riders:{city}:updates`.
- Online freshness is strictly `< 60s` (`ageMs < 60_000`). Candidate searches (`GEOSEARCH ... ASC`) always recheck last-seen scores in batch and break equal distances deterministically by `riderId`.
- The worker runs an atomic stale-cleanup Lua script every 15 seconds that rechecks each rider's `seen` score before removing from both sets, so concurrent fresh pings are never evicted. Redis outages return `503 REDIS_UNAVAILABLE`.

## Reliable dispatch queue

- The worker runs an outbox relay (`ORDER_READY`, `OFFER_EXPIRE`) that claims due unpublished rows using `FOR UPDATE SKIP LOCKED` with recoverable PostgreSQL leases, enqueues to BullMQ with the outbox event UUID as the stable `jobId` outside the database transaction, marks published only if the lease is still current, and applies backoff on publish failure.
- Every dispatch job rechecks current database state (skipping cancelled, non-`READY`, already-assigned, or live-offer orders), making duplicate deliveries safe even after Redis eviction or crashes between enqueue and acknowledgement.
- A periodic reconciler expires overdue `PENDING` offers under the global lock order (`Order → Rider → Offer`), releases `reserved` exactly once, and re-enqueues stranded `READY` orders after a cooldown window.
- Candidate selection searches `riders:{city}:geo` nearest-first within a configurable radius (`5000m` default), filters stale (`>= 60s`) and already-attempted riders for the round, batches capacity queries from PostgreSQL, expands the page past ineligible closer riders, breaks distance ties deterministically by `riderId`, and schedules bounded `ORDER_READY` retries (`5, 10, 20, 30, 60s`) via the outbox when no candidate qualifies.
- Offer creation locks `Order` then candidate `Rider` (`FOR UPDATE`), rechecks `READY`, no active assignment, no pending offer, and free capacity, increments `Rider.reserved`, inserts a `PENDING` `Offer` with a fresh 30-second PostgreSQL `clock_timestamp()` deadline, and writes a durable `OFFER_EXPIRE` outbox row at `availableAt = expiresAt` in the same transaction. On rider contention, the worker releases locks and tries the next candidate. Riders inspect unexpired pending offers via `GET /api/riders/:id/offers` (`{ offers: [{ offer_id, order_id }] }`).
- `POST /api/riders/:id/offers/:offerId/accept` locks `Order → Rider → Offer`, validates ownership, `PENDING`, `READY`, and `expiresAt > clock_timestamp()` (equality is expired → `409 OFFER_EXPIRED`), atomically converts `reserved - 1, active + 1`, inserts `Assignment`, keeps the order `READY` until pickup, and writes an `ORDER_ASSIGNED` outbox event. Delivery (`DELIVERED`) and cancellation (`CANCELLED`) release active assignments or pending reservations exactly once.
- Offer expiry propagates `round` and `excluded_rider_ids` from the durable `OFFER_EXPIRE` outbox event into the redispatch `ORDER_READY` event, resets to the next round after exhaustion and backoff (up to `maxRounds`), and skips harmlessly if the offer was already accepted or cancelled.

## Two-order route batching

- Riders with `capacity >= 2` can carry up to two active orders on one planned route (`Route` and `RouteStop` models with `PICKUP` / `DROPOFF` sequence constraints). Capacity-1 riders never batch.
- During both offer creation and lock-held offer acceptance, `planBatchRoute` evaluates all pickup-before-dropoff permutations (respecting any already-completed pickup stops) against two bounds: pickup proximity (`maxPickupDistanceMeters = 1500`) and added ETA detour (`maxDetourSeconds = 300`) enforced for **both** orders. If the second order violates compatibility under lock at accept time, acceptance returns `409 ROUTE_INCOMPATIBLE`.
- Marking an order `PICKED_UP` or `DELIVERED` completes its corresponding route stop; `CANCELLED` removes its incomplete stops cleanly. Per-order SSE ETAs walk only the caller's own remaining stops without exposing sibling orders.

## Surge-aware assignment

- Enabled by `SURGE_ENABLED=true` on the worker (default `false`). Pickup demand is grouped into `0.02°` grid cells (`waiting READY` orders with no active assignment and no live `PENDING` offer divided by fresh online available rider slots within the `5000m` base radius). Zero supply with waiting orders is tracked explicitly (`ratio: null, zeroSupply: true`).
- Hysteresis state persists per cell in Redis (`surge:{city}:area:{latCell}:{lngCell}`): enters surge at `ratio >= 2.0` or zero supply, holds until `ratio < 1.3`, expands in bounded stages (`[5000, 7500, 10000]`, hard cap `10000m`), and logs safe scalar metrics (`dispatch.surge_evaluated`). Nearest-first ordering, freshness (`< 60s`), exclusions, and capacity checks remain strictly enforced.

## Distributed rate limiting

- Atomic Redis fixed-window Lua counters (`INCR` + `PEXPIRE` on first hit) enforce shared quotas across all API instances. Authenticated routes are keyed by `actor.id`; public routes (`POST /api/eval/actors`, `GET /api/restaurants/:id/menu`, `POST /api/payments/webhook`) are keyed by `req.ip` using explicit `TRUST_PROXY` configuration.
- Exceeding a quota returns `429 RATE_LIMITED` in the standard error envelope with `Retry-After`, `X-RateLimit-Limit`, and `X-RateLimit-Remaining` headers.
- Default per-minute budgets: `eval.actors` `30/min` (fail-closed → `503 REDIS_UNAVAILABLE`), `payments.webhook` `600/min` (fail-open), `catalog.menu` `600/min` (fail-open), `orders.create` `120/min` (fail-open), `orders.read` `300/min` (fail-open), `orders.status` `300/min` (fail-open), `orders.track` `30/min` (fail-open), `riders.location` `60/min` (fail-open), `riders.offers` `600/min` (fail-open), `riders.accept` `120/min` (fail-open), `support.ask` `60/min` (fail-open), and `admin.ops` `120/min` (fail-open). Fail-open routes emit a `rate_limit.unavailable` warning so transient Redis hiccups do not drop live deliveries or webhooks.

## Explainable dispatch decisions

- Each worker dispatch search persists one compact `DispatchDecision` row containing `round`, `retryAttempt`, `radiusMeters`, candidate filter counts (`nearbyCount`, `staleCount`, `fullCount`, `excludedCount`, `batchRejectedCount`), surge flags (`surgeActive`, `surgeRatio`, `surgeZeroSupply`), `selectedRiderId`, `selectedDistanceMeters`, `batchDetourSeconds`, `outcome`, and `reason`—never full location trails.
- Admins inspect the ordered timeline via `GET /api/admin/orders/:id/dispatch-decisions`. Customer support (`POST /api/support/ask`) receives only safe aggregate counts (`decision_summary`) with no rider IDs or coordinates, and `classifyDelayEvidence` incorporates `NO_ELIGIBLE_RIDERS` decision rows to distinguish rider shortages from expired unanswered offers.

## Customer SSE tracking and ETA

- `GET /api/orders/:id/track` (owning customer JWT only via `Authorization: Bearer`): validates ownership before sending SSE headers (`X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`), subscribes to Redis Pub/Sub (`orders:{city}:updates` and `riders:{city}:updates`) **before** loading the authoritative PostgreSQL + Redis snapshot, buffers intervening events, discards stale observations (`observed_at_ms <= lastObservedAtMs`), emits `order_status` and `rider_location` (with route-aware Haversine ETA, `roadMultiplier = 1.2`, `speed = 4 m/s`), sends heartbeat comments, cleans up listeners on disconnect, and stops sharing coordinates + closes once the order reaches `DELIVERED` or `CANCELLED`.

```sh
curl -N -H "Authorization: Bearer $CUSTOMER_JWT" \
  http://localhost:3000/api/orders/$ORDER_ID/track
```

## Grounded support and delay classification

- `POST /api/support/ask` (owning customer JWT): binds three zero-arg read-only tools (`getOrderState`, `getDispatchHistory`, `getEta`) to the verified `(actor, order_id)` scope so neither prompts nor models can cross customers, mutate state, or invent ETAs. A local nearest-neighbour text classifier selects status, delay or ETA from example questions. Only the tool results supply answer facts. With GROQ_API_KEY set on the server, Groq composes answers by selecting and ordering verified sentences. Only the question and those sentence options go to Groq. The API rejects any new factual wording and falls back to the local classifier. GROQ_MODEL defaults to openai/gpt-oss-20b. Before assignment, travel_after_pickup_seconds estimates only the pickup-to-drop-off leg. A fresh assigned rider ping enables eta_seconds. Candidate rider IDs are never exposed to customers.
- `GET /api/admin/orders/:id/delay-evidence` (admin JWT): returns deterministic delay classifications (`RESTAURANT_DELAY`, `RIDER_SHORTAGE`, `OFFER_TIMEOUT`, `RIDER_OFFLINE`, `PICKUP_DELAY`, `DELIVERY_DELAY`, or `UNKNOWN`) with supporting signals and documented thresholds (`prep=900s`, `pickup=600s`, `delivery=1800s`, `rider_stale=60s`).

## Load simulator (G2 checkpoint)

Run the end-to-end public API simulator against a local or deployed server (with `ENABLE_EVAL_ACTORS=true` and `PAYMENT_WEBHOOK_SECRET` set):

```sh
npm run simulate -- --url http://127.0.0.1:3000 --profile default
npm run simulate -- --url http://127.0.0.1:3000 --profile burst
```

`default` sends 200 orders with 100 moving riders (capacity 2); `burst` spreads 300 orders over 120 seconds. Output reports arrival time separately from drain time, time-to-first-offer p50/p95, completion p50/p95, SSE latency, retries, failures, and M1–M7 contract checks.

## Authentication and admin provisioning

Protected routes require `Authorization: Bearer <token>`. Verification enforces `HS256`, expiry, `iss`, `aud`, UUID `sub`, and a valid `role` (`CUSTOMER`, `RESTAURANT`, `RIDER`, or `ADMIN`). Both authentication (`401`) and authorization (`403`) failures use the shared error envelope and log once through `log.requestError` without disclosing token values.

No public endpoint mints admin tokens. Provision an admin user and expiring JWT privately:

```sh
npm run admin:provision
npm run admin:provision -- --ttl 3600
```

## Endpoints

- [GET /health](http://localhost:3000/health) checks HTTP process liveness only.
- [GET /ready](http://localhost:3000/ready) checks PostgreSQL and Redis connectivity. Returns `200` when both are reachable or `503` with per-dependency status (`ok`, `down`, or `unconfigured`) and the shared error envelope.
- [Swagger UI](http://localhost:3000/docs) documents implemented endpoints.
- [OpenAPI JSON](http://localhost:3000/openapi.json) exposes the contract.

Every response includes `X-Request-Id`. API errors include the same ID in
`{"error":{"code":"NOT_FOUND","message":"Route not found","request_id":"…"}}`.

The Express app factory (`createApp` in `src/app.js`) is separate from `src/server.js` so integration tests can exercise routes and middleware without opening production connections.

## Worker and queue verification

Dedicated ioredis connections isolate each workload role:

- `command`: bounded retries (`maxRetriesPerRequest: 2`, `enableOfflineQueue: false`, `commandTimeout: 2000`) for API commands and readiness probes.
- `queue`: bounded retries (`maxRetriesPerRequest: 2`, `enableOfflineQueue: false`, `commandTimeout: 3000`) for BullMQ producers.
- `worker`: blocking-safe (`maxRetriesPerRequest: null`, `enableOfflineQueue: true`) for BullMQ workers and `QueueEvents`.
- `subscriber`: dedicated Pub/Sub connection (`maxRetriesPerRequest: null`).

The Redis deployment backing BullMQ should use `maxmemory-policy noeviction`. The worker verifies this at startup when `CONFIG GET` is permitted and warns safely if eviction is enabled or unverified.

With the worker running (or stopped to test delayed recovery):

```sh
npm run queue:test-job -- --wait
npm run queue:test-job -- --delay 5000
```

Both `src/server.js` and `src/worker.js` handle `SIGTERM` and `SIGINT` with a single-flight graceful shutdown: stop accepting new HTTP requests or jobs, drain in-flight work (10s timeout), then close Redis clients and the Prisma/PostgreSQL pool.

## Logging

Use `src/logger.js` once at the boundary handling a failure. Throw errors from services and let the Express error middleware (`log.requestError`) or BullMQ worker boundary (`log.workerError`) log them. JSON lines go to stdout for `info` and stderr for `warn` and `error`.

Allowed structured fields are fixed: `time`, `level`, `event`, `code`, `request_id`, `status`, `method`, `port`, `dependency`, `role`, `queue`, `job_id`, `attempt`, `duration_ms`, `signal`, `concurrency`, `policy`, `radius_m`, `surge_active`, `waiting_orders`, `available_slots`, `route`, `connections`, `waiting_clients`, and `limit`. Runtime error codes are mapped through an explicit allowlist (`classifyErrorCode`) so raw exceptions, URLs, credentials, bodies, tokens, and headers never enter logs.

## Hosted database and dispatch performance

The API and worker each own a bounded PostgreSQL pool. The hosted service uses `DB_POOL_MAX=12` per process and `WORKER_CONCURRENCY=6`. Prisma manages the schema, migrations and model queries. A Prisma client extension executes parameterized SQL templates directly on the same pg pool for high-frequency operations. Each write transaction keeps one checked-out connection through commit or rollback. Failed rollbacks discard the connection.

The API groups concurrent offer polls for up to 30 ms and separates results by authenticated rider. A Redis script reads distances, coordinates and freshness together. The worker overlaps the base-radius search with surge evaluation and repeats the search when the radius changes. Every reservation still checks the order and capacity under locks. During bursts the relay looks for due work every 250 ms, with up to four independent publications at a time.

## Data model

A user owns a customer, restaurant or rider profile. Admins need no profile.
A customer places orders with one restaurant. Each order has price snapshots,
status history, a payment with provider events and a creation retry record.
An order can receive successive rider offers. An accepted offer connects the
order and rider to an assignment. Outbox events belong to the order and are
written in the same transaction as the business change.

## Database checks

Run `npm run db:validate` and `npm run db:generate` after schema changes.
Run `npm run test:db` on macOS or Linux with `initdb`, `pg_ctl` and `psql` on `PATH`.
It creates a temporary PostgreSQL cluster, applies the migration, exercises
constraints, rolls back the fixtures and stops the cluster. No Neon account is
needed for these tests. For deployment, use the direct Neon URL in `DIRECT_URL`
for `npm run db:migrate` and reserve the pooled `DATABASE_URL` for runtime.

Amounts are integer minor units. The SQL migration adds checks and partial
unique indexes. Review future migrations for these guards. The capacity check
bounds rider counters. Dispatch transactions must still update counters and
offer or assignment rows together under locks to keep them synchronized.

## Architecture and limitations

- **Consistency & locks**: Every mutation acquires PostgreSQL row locks in global order (`Order → Rider → Offer`, or `Order → Payment`) and compares offer deadlines against `clock_timestamp()`, never process clocks or `now()`.
- **Outbox & idempotency**: State changes, order creation idempotency records, and dispatch triggers (`ORDER_READY`, `OFFER_EXPIRE`) commit atomically in PostgreSQL; BullMQ relays run outside transactions with stable UUID job IDs and reconciler recovery.
- **Limitations** — The map uses road geometry when available. The ETA can use remaining road distance after pickup and otherwise estimates distance from coordinates and a road multiplier. There is no live traffic feed. Support selects verified statements with Groq when configured and falls back to local intent matching. Two-order route batching and surge radius expansion operate per pickup area using Redis GEO and PostgreSQL state; run migrations privately with `DIRECT_URL`. Runtime settings include `DATABASE_URL`, `REDIS_URL` (`rediss://` in production), `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET`, and `ENABLE_EVAL_ACTORS` (on evaluation hosts only) with both API and worker deployed on the same Git revision.

## Earlier local results before the hosted performance changes

- `cd server && npm run db:validate && npm run db:generate && npm run test:db && npm test`: **36 test files / 110 tests passed** (9.32s) across all 3 migrations (`202612210001_initial`, `202612220001_batch_routes`, `202612220002_dispatch_decisions`).
- `cd client && npm test && npm run build`: **6 / 6 tests passed**, Vite production bundle built cleanly.
- Embedded G2 simulator checkpoint (`simulator-pg.test.js`, 24 orders, 6 capacity-2 riders, distributed rate limiting enabled): `completed=24`, `failed=0`, `remaining=0`, `peak_observed_active=12`, `arrival_ms=662`, `drain_ms=5486`, `sse_first_event_ms=49.1`, `time_to_first_offer_ms` p50 `293` / p95 `5345`, `completion_ms` p50 `480` / p95 `5501`, all M1–M7 checks `true`.
- The hosted evaluation uses Neon and Upstash over TLS. See [hosted checks](#hosted-checks) for the current live test procedure.
