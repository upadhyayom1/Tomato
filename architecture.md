# Tomato Live architecture

[README](README.md) · [Live API](https://tomato-live-om.onrender.com/docs/) · [Open the full-size diagram](assets/tomato-live.svg)

**PostgreSQL decides who owns an order. Redis tells the worker who is nearby.** Another order can take the last available slot while the worker is searching, so the worker checks capacity again inside a database transaction. Customers see the resulting assignment and movement through an authenticated event stream.

![Tomato Live system diagram showing the four clients, Express API, PostgreSQL, Redis, BullMQ worker, payment and routing integrations, and the checkout-to-delivery workflow including offer expiry and tracking.](assets/tomato-live.svg)

[Runtime](#runtime) · [Order states](#order-and-payment-states) · [Dispatch](#from-ready-to-an-offer) · [Concurrency](#how-assignment-stays-safe) · [Tracking](#location-and-live-tracking) · [Support](#support-and-operations) · [Recovery](#failure-and-recovery)

## Runtime

[The supervisor](server/src/combined.js) starts two Node.js child processes on one Render web service. [Express](server/src/server.js) serves the React build, HTTP routes and SSE connections. [The worker](server/src/worker.js) runs the outbox relay, BullMQ consumers, offer recovery and stale location cleanup. An unexpected child exit shuts down its sibling and exits the supervisor with an error.

Both processes share the same PostgreSQL database and Redis instance. Each owns a separate database pool. The API has a dedicated Redis subscriber so that a long-lived subscription does not occupy a command connection. BullMQ has separate producer and worker connections.

| Data | Where it lives | Why |
| --- | --- | --- |
| `Order`, `OrderItem`, `Payment`, `PaymentEvent`, `StatusChange`, `IdempotencyRecord` | PostgreSQL | Checkout, pricing, payment and state changes need durable transaction boundaries. |
| `Rider`, `Offer`, `Assignment`, `Route`, `RouteStop` | PostgreSQL | Row locks and constraints protect capacity and assignment across concurrent requests. |
| `OutboxEvent`, `DispatchDecision` | PostgreSQL | The outbox records work to publish. Decisions explain what the worker observed and chose. |
| Current positions, last-seen times, surge state and rate counters | Redis | The application updates these frequently and can expire or replace them. |
| Dispatch jobs and live notifications | BullMQ and Redis Pub/Sub | BullMQ handles retried work. Pub/Sub tells active streams to refresh their snapshots. |
| Street geometry | API process memory | A bounded cache avoids a routing request for every location update. Each process maintains its own cache. |

[Prisma schema](server/prisma/schema.prisma) · [Database constraints](server/prisma/migrations/202612210001_initial/migration.sql) · [Database adapter](server/src/infrastructure/database/prisma.js) · [Redis clients](server/src/infrastructure/redis/client.js)

## Order and payment states

Three records answer different questions. The **order** records kitchen and delivery progress. The **payment** records whether the provider confirmed the amount. The **offer** records whether a specific rider can take the job. A paid order can still be `PLACED`, and an assigned order can still be `READY`.

| Current order | Allowed action | Who can perform it | Cancellation permitted for |
| --- | --- | --- | --- |
| `PLACED` | Move to `ACCEPTED` after payment succeeds | Owning restaurant | Owning customer, owning restaurant or admin |
| `ACCEPTED` | Move to `READY` and record dispatch work | Owning restaurant | Owning restaurant or admin |
| `READY` | Move to `PICKED_UP` after assignment | Assigned rider | Admin |
| `PICKED_UP` | Move to `DELIVERED` and release capacity | Assigned rider | Nobody |
| `DELIVERED` or `CANCELLED` | Terminal state | Nobody | Nobody |

### Checkout and retries

1. The [order validator](server/src/modules/orders/validation.js) validates the customer input, merges duplicate menu lines, sorts them by menu item ID and hashes the normalized restaurant, items and drop-off.
2. The [order service](server/src/modules/orders/service.js) reads menu prices from PostgreSQL, rejects mixed restaurants and computes the total in integer paise. A single transaction stores the order, items, initial history, pending payment and original response.
3. The primary key on `(customerId, key)` resolves concurrent creates. If two requests race, the losing transaction rolls back and reads the winning response. Matching intent returns the original `201` with `Idempotency-Replayed: true`. Changed intent returns `409 IDEMPOTENCY_KEY_REUSED`.

### Payment and kitchen acceptance

[Express](server/src/app.js) captures raw webhook bytes before JSON parsing. [Signature verification](server/src/modules/payments/signature.js) checks the timestamp window and compares the HMAC-SHA256 digest in constant time. The [payment transaction](server/src/modules/payments/service.js) locks the order and then its payment, checks the provider event ID, amount and payable state, and records success once.

Payment success leaves the order `PLACED`. The restaurant must explicitly accept it. The [transition table](server/src/modules/orders/transitions.js) enforces role and state restrictions. A cancellation releases any pending reservation or active assignment and removes incomplete stops for that order.

## From READY to an offer

### Commit the work before publishing it

An HTTP handler that writes to PostgreSQL and then submits a job can crash between those two operations. Tomato writes `READY`, the status history and an `ORDER_READY` outbox record **in one PostgreSQL transaction**. The HTTP request can finish without waiting for Redis, a rider search or a rider response.

1. The [outbox relay](server/src/modules/dispatch/outbox.js) claims up to 20 due events with `FOR UPDATE SKIP LOCKED` and a 30-second lease. Competing relays skip rows another relay is claiming.
2. After the claim commits, the relay publishes up to four events concurrently to the [BullMQ dispatch queue](server/src/infrastructure/queues/dispatchQueue.js). The outbox UUID doubles as the job ID. The publisher marks the event published only if it still holds that lease.
3. The [consumer](server/src/workers/dispatch.js) rechecks the order. A cancelled, assigned or already offered order needs no new offer. Only `ORDER_READY` and `OFFER_EXPIRE` drive this queue.

A crash after publishing can cause another publication attempt. BullMQ deduplicates a retained job ID, and PostgreSQL checks protect the business operation even if the job runs again. This is **at-least-once processing** with guarded writes.

### Select a rider

The [candidate search](server/src/modules/dispatch/candidates.js) starts at the restaurant, using a 5 km radius. A Redis script returns nearby IDs, distances, coordinates, last-seen scores and Redis time together. Distances are geographic, so the closest rider by this measure may have a longer road journey.

The worker filters stale riders and riders already tried in the current round. It loads capacity in bulk from PostgreSQL and removes riders with no free slots. The search starts with 20 nearby entries and expands up to 200 if a page has no eligible riders. Distance orders the remaining candidates, with rider ID breaking ties. A later capacity or route conflict can send the worker to the next candidate.

**Surge.** With `SURGE_ENABLED=true`, the [surge policy](server/src/modules/dispatch/surge.js) compares waiting ready orders in a 0.02° pickup cell with fresh available slots inside the base radius. Waiting orders with zero supply or a ratio of at least 2 trigger expansion from 5 to 7.5 and then 10 km. An active surge holds until the ratio drops below 1.3, reducing rapid switches between radii. Surge changes search distance only.

**Batching.** The [route planner](server/src/modules/dispatch/batching.js) considers a second order when the rider has capacity and the kitchens are at most 1.5 km apart. It tries valid pickup-before-drop-off permutations, preserving completed pickups. It rejects plans that add over five minutes to either order or put the new order over a one-hour ETA. Among feasible routes it minimizes total estimated time. Acceptance rechecks feasibility under the rider lock and replaces only pending [route stops](server/src/modules/dispatch/routeRepository.js). The planner caps a route at two active orders.

## How assignment stays safe

The worker's candidate list is a snapshot. A second worker might see the same available slot. The decisive checks happen in [offers.js](server/src/modules/dispatch/offers.js) after acquiring locks in the order **Order → Rider → Offer** whenever all three are needed.

| Operation | Change inside the transaction | Result |
| --- | --- | --- |
| Reserve | Recheck `READY`, no active assignment, no pending offer and free capacity. Increment `reserved`. Insert the pending offer and a due `OFFER_EXPIRE` event. | One slot is held for 30 seconds. |
| Accept | Check the authenticated rider, pending state, deadline, order and route. Decrement `reserved`, increment `active`, insert the assignment and persist the route. | The offer is `ACCEPTED`. The order remains `READY`. |
| Expire | Recheck that the offer is pending and due. Set it to `EXPIRED` and decrement `reserved` once. | If still ready and unassigned, queue another search excluding this rider for the round. |
| Pick up | Complete the pickup stop under the rider lock. | A concurrent route rewrite cannot reintroduce a completed pickup. |
| Deliver | Complete the drop-off, timestamp the assignment release and decrement `active`. | The slot is available again. |

The database has two partial unique indexes. `one_pending_offer` permits at most one pending offer per order. `one_active_assignment` permits at most one unreleased assignment per order. The `rider_capacity` check enforces non-negative counters and `reserved + active <= capacity`.

**Two orders race for the final slot.** Suppose a rider has capacity 2, one active delivery and no reservations. Both workers see one free slot. One locks the rider and increments `reserved` to 1. The other waits, then sees `active + reserved = 2` and tries another rider.

**An acceptance arrives at the deadline.** The database checks `expiresAt > clock_timestamp()` during acceptance. Equality counts as expired. A late request gets `409 OFFER_EXPIRED` even when the expiry worker has yet to run. The expiry worker or reconciler releases the reservation. A late HTTP request cannot release it twice.

Riders poll their own offer inbox. The API groups up to 128 simultaneous polls or waits up to 30 ms, performs one fresh database read and separates the results by authenticated rider ID. It excludes expired offers even before cleanup.

[Parallel dispatch tests](server/tests/integration/dispatch-races-pg.test.js) · [Deadline tests](server/tests/integration/dispatch-expiry-pg.test.js) · [Acceptance tests](server/tests/integration/offer-accept-pg.test.js)

## Location and live tracking

### Why SSE and Redis GEO

Customers receive events in one direction. Riders already send location updates by HTTP, so an authenticated SSE response handles the remaining communication without a bidirectional protocol. A reconnect starts with a new snapshot, which is useful on mobile networks.

The dispatch query needs nearby points ordered by distance. Redis GEO supports that query alongside the freshness index and Pub/Sub. The trade-off is that the system cannot reconstruct yesterday's trip from these keys. Historical route analysis would require separate durable samples.

### Five-second rider pings

Each [location request](server/src/modules/riders/routes.js) must match the caller's rider ID. One [Redis Lua script](server/src/modules/riders/locationIndex.js) obtains server time, writes longitude and latitude with `GEOADD`, updates the last-seen sorted set with `ZADD` and publishes the observation. The application keeps the latest position per rider. Ingestion writes no PostgreSQL row per ping. Open customer streams can still trigger database reads to verify the assignment.

At age **60 seconds or greater**, a position is ineligible for dispatch. Search checks freshness directly using `ZMSCORE`. Every 15 seconds a [cleanup job](server/src/modules/riders/cleanup.js) checks up to 500 stale entries and removes them from both sets. A new ping before cleanup protects a returning rider.

At 100 riders sending every five seconds, ingestion averages 20 requests per second. Riders can send in bursts. Additional work comes from offer polling, queue traffic and refreshing open tracking streams.

### Customer stream

The [tracking endpoint](server/src/modules/tracking/routes.js) verifies the owning customer's JWT before opening `GET /api/orders/:id/track`. The browser [uses fetch](client/src/services/sse.ts) to include the bearer token in a header.

1. Subscribe to order notifications before loading the snapshot. Buffer up to 50 updates during initialization.
2. Read the order and active assignment from PostgreSQL. Subscribe to the assigned rider and read the latest fresh Redis position.
3. Emit `order_status` on status changes and `rider_location` for newer GPS timestamps. Each location event includes `lat`, `lng`, `eta_seconds`, `pickup_eta_seconds`, `observed_at` and `calculated_at`.
4. Refresh on notifications and every 15-second heartbeat. A reconnect reads current state. Pub/Sub has no durable event history.
5. On delivery or cancellation, emit the terminal status, remove listeners and close the stream. A disconnected or slow client also releases its subscriptions.

### How the ETA changes

| Stage | Estimate shown |
| --- | --- |
| Before assignment | Support can estimate the trip after pickup. Preparation and rider arrival remain unknown. |
| Assigned and `READY` | The kitchen sees time to pickup. The customer's estimate includes the approach and delivery legs. |
| `PICKED_UP` | The customer sees the remaining journey. For a batch, the estimate accounts for intervening stops without exposing the other order. |
| GPS missing or stale | The stream withholds stale positions. Support reports the missing evidence instead of inventing an arrival time. |

The [base estimate](server/src/modules/tracking/eta.js) uses great-circle distance × 1.2 divided by 4 m/s. Interactive [route requests](server/src/modules/tracking/roads.js) can fetch street geometry from OSRM. When a position is within 60 m of a cached route segment, the server can project it onto the route and estimate remaining road distance. Multi-order routes use the planned stops. No live traffic feed is involved.

Road geometry is optional. The map falls back to an approximate line when the provider cannot return a route. The default provider receives route coordinates. A process caches up to 200 routes for an hour and limits new requests to one per 1.1 seconds. Neither dispatch nor GPS ingestion waits for OSRM.

## Support and operations

The [support service](server/src/modules/support/service.js) authorizes the owning customer and calls three [read-only tools](server/src/modules/support/tools.js) bound to that order.

| Tool | Evidence |
| --- | --- |
| `getOrderState` | Current status, assignment and order history |
| `getDispatchHistory` | Offers, timeouts, retries and summarized dispatch decisions |
| `getEta` | Location freshness, remaining stops and travel estimate |

The server prepares sentences from those facts. When configured, [Groq](server/src/modules/support/groq.js) receives the question and sentence options and selects the intent and section order. Required facts are added back if omitted. With no API key or an invalid provider response, the local classifier and verified statements still work. Responses identify the source as `groq`, `local_classifier` or `fallback`.

[Delay classification](server/src/modules/support/delays.js) uses evidence such as expired offers, rider availability and time in each stage. It can return `RESTAURANT_DELAY`, `RIDER_SHORTAGE`, `OFFER_TIMEOUT`, `RIDER_OFFLINE`, `PICKUP_DELAY`, `DELIVERY_DELAY` or `UNKNOWN`. Admins can inspect [decision records](server/src/modules/dispatch/decisions.js) including search radius, candidate counts, surge, distance and batching detour.

## Failure and recovery

| Failure | Behavior |
| --- | --- |
| Publisher crashes or Redis is unavailable | An unpublished outbox row can be claimed after its lease expires. Publish failures use backoff. Failed BullMQ jobs have up to five attempts with exponential backoff. |
| No eligible rider | The worker schedules new searches after 5, 10, 20, 30 and 60 seconds. Excluded riders may become eligible again in a later round. |
| Expiry job is lost or an order stalls | The [reconciler](server/src/modules/dispatch/reconciler.js) runs every 10 seconds. It expires overdue offers and rechecks ready orders with no assignment, live offer, pending dispatch event or recent dispatch event within 15 seconds. |
| Redis location write fails | The rider receives `503 REDIS_UNAVAILABLE`. A previous ping ages out normally. |
| Too many requests | [Redis counters](server/src/infrastructure/redis/rateLimiter.js) enforce fixed windows by actor or IP. A rider can send 60 location pings per minute. Exceeding the limit returns `429` and `Retry-After`. During limiter failure, evaluation provisioning fails closed and most other limits fail open. |
| Service restarts | Committed orders and assignments remain in PostgreSQL. Customers reconnect for a snapshot and riders resume pings. The worker resumes relay and reconciliation. |

## Operational limits

The hosted configuration uses `DB_POOL_MAX=12` per process and `WORKER_CONCURRENCY=6` on the worker. [Prisma and parameterized SQL](server/src/infrastructure/database/prisma.js) share each process's pool. A transaction keeps its connection until commit or rollback. Pool budgets must include both processes and any additional replicas.

The single Render instance shares CPU between HTTP traffic and the worker. The processes can be deployed separately using `npm start` and `npm run worker` from `server/`. Before scaling, measure database pool wait, oldest unpublished event age, offer latency and active SSE connections. The location index currently uses one city namespace.

[Readiness](https://tomato-live-om.onrender.com/ready) checks database and Redis connectivity. A successful response alone cannot establish that orders are moving. Use the [hosted delivery check and benchmark](README.md#verify-the-hosted-api) to verify the full path.
