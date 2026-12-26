# Tomato Live

Tomato Live dispatches food orders to nearby riders and streams their progress to customers. A restaurant marks a paid order ready, a BullMQ worker offers it to the nearest eligible rider, and the customer receives location and ETA updates over Server-Sent Events (SSE).

[Live app](https://tomato-live-om.onrender.com/) · [Swagger UI](https://tomato-live-om.onrender.com/docs/) · [OpenAPI JSON](https://tomato-live-om.onrender.com/openapi.json) · [Architecture and workflow diagram](architecture.md) · [Service readiness](https://tomato-live-om.onrender.com/ready)

[API walkthrough](#api-walkthrough) · [Run from source](#run-from-source) · [Hosted tests](#verify-the-hosted-api) · [Benchmark](#hosted-benchmark)

## Try a delivery

Use the [connected app](https://tomato-live-om.onrender.com/) in one browser tab. The role switcher keeps the same order visible as you move between accounts. Use fictional addresses and test data. The evaluation service stores orders and simulates payment.

1. **Customer** — Add a dish, set the drop-off, and place an order. Complete the test payment if it is pending.
2. **Restaurant** — Accept the paid order, then mark it ready. This queues dispatch.
3. **Rider** — Go online and accept the offer within 30 seconds. Watch the rider approach the kitchen, then confirm pickup.
4. **Customer** — Open live tracking. Watch the rider and ETA change. Ask “Where is my order?” or “Why is it late?” in Order help.
5. **Rider** — Confirm delivery. Switch back to the customer to check the final status.
6. **Admin** — With a [privately provisioned token](#admin-access), inspect the dispatch decisions, search radius and delay evidence for the order.

The [sample tour](https://tomato-live-om.onrender.com/?preview) keeps its orders in the browser. Choose **Exit demo** to use the hosted API.

## How it works

| Component | Responsibility |
| --- | --- |
| [Express API](server/src/app.js) | Authenticates role-scoped JWTs, validates requests with Zod, prices orders, verifies payments and serves the tracking stream. |
| [PostgreSQL on Neon](server/prisma/schema.prisma) | Stores orders, payment events, rider capacity, offers, assignments, route stops and dispatch work. Prisma manages the schema and shares a connection pool with parameterized SQL. |
| [Redis on Upstash](server/src/modules/riders/locationIndex.js) | Indexes GPS positions and last-seen times, publishes tracking updates, holds rate limits and backs BullMQ. |
| [Dispatch worker](server/src/worker.js) | Publishes committed work, finds riders, reserves capacity, expires unanswered offers and recovers stalled orders. |
| [React client](client/src/services/live.ts) | Connects the four roles to the same API. Vite builds the client and Leaflet displays the delivery route. |

**Order lifecycle**

`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`

Payment success lets the restaurant accept the order. A rider accepting an offer creates an assignment while the order stays `READY`. Only the assigned rider can confirm pickup and delivery. See the [state and cancellation rules](architecture.md#order-and-payment-states) and [concurrency controls](architecture.md#how-assignment-stays-safe).

## API walkthrough

Use the hosted origin `https://tomato-live-om.onrender.com`. Send JSON bodies with `Content-Type: application/json`. For protected requests, send `Authorization: Bearer <token>` for the role making the request. Monetary values are **integer paise** in INR.

### Create evaluation accounts

These shell examples use curl, jq and Node.js. The first request creates a customer, a restaurant with a menu and a rider. Keep the returned tokens private.

```sh
BASE=https://tomato-live-om.onrender.com
ACTORS=$(curl -fsS "$BASE/api/eval/actors" \
  -H 'Content-Type: application/json' \
  -d '{"riders":1,"restaurants":1,"customers":1,"near":{"lat":12.97,"lng":77.64},"rider_capacity":2}')
RESTAURANT_ID=$(printf '%s' "$ACTORS" | jq -er '.restaurants[0].id')
CUSTOMER_TOKEN=$(printf '%s' "$ACTORS" | jq -er '.customers[0].token')
RESTAURANT_TOKEN=$(printf '%s' "$ACTORS" | jq -er '.restaurants[0].token')
RIDER_ID=$(printf '%s' "$ACTORS" | jq -er '.riders[0].id')
RIDER_TOKEN=$(printf '%s' "$ACTORS" | jq -er '.riders[0].token')
```

The response contains `riders`, `restaurants` and `customers` arrays. Each entry has an `id` and a `token`. Riders also have a `capacity`. A rider appears in the geographic index after the first location ping.

### Place and pay for an order

Fetch the first menu item and generate one key per checkout. For a retry, reuse the existing key and payload.

```sh
ITEM_ID=$(curl -fsS "$BASE/api/restaurants/$RESTAURANT_ID/menu" | jq -er '.items[0].id')
KEY=$(node -p "require('node:crypto').randomUUID()")
BODY=$(jq -nc --arg kitchen "$RESTAURANT_ID" --arg item "$ITEM_ID" \
  '{restaurant_id:$kitchen, items:[{menu_item_id:$item, quantity:1}], dropoff:{lat:12.98,lng:77.65}}')
ORDER=$(curl -fsS "$BASE/api/orders" \
  -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  -H "Idempotency-Key: $KEY" \
  -H 'Content-Type: application/json' -d "$BODY")
ORDER_ID=$(printf '%s' "$ORDER" | jq -er '.id')
printf '%s' "$ORDER" | jq '{id, status, total, payment_status}'
```

The initial response includes `status: PLACED`, `payment_status: PENDING` and the server-calculated `total`. A matching retry returns the original `201` response. Reusing the key for a different checkout returns `409 IDEMPOTENCY_KEY_REUSED`.

On the evaluation deployment, the owning customer can call `POST /api/eval/orders/:id/pay`. The server signs a mock event and sends it through the same [payment webhook](#payment-webhook) as the automated tests.

```sh
curl -fsS -X POST "$BASE/api/eval/orders/$ORDER_ID/pay" \
  -H "Authorization: Bearer $CUSTOMER_TOKEN"
```

### Prepare, dispatch and track

Use the IDs and role tokens above with [Swagger UI](https://tomato-live-om.onrender.com/docs/) or your API client. For a scripted run through delivery, skip manual setup and use the [live check](#verify-the-hosted-api).

| Method and path | Caller | What to send or expect |
| --- | --- | --- |
| `POST /api/orders/:id/status` | Restaurant | Send `{"status":"ACCEPTED"}` after payment, then `{"status":"READY"}` when prepared. |
| `POST /api/riders/:id/location` | Rider | Send `{"lat":12.97,"lng":77.64}` every five seconds. Start before marking the order ready. |
| `GET /api/riders/:id/offers` | Rider | Returns `{"offers":[{"offer_id":"…","order_id":"…"}]}`. Add `?expiry=true` for the deadline. |
| `POST /api/riders/:id/offers/:offerId/accept` | Rider | Send an empty request body. An expired offer returns `409 OFFER_EXPIRED`. |
| `GET /api/orders/:id` | Authorized order participant or admin | Read status, total, history and the active rider, subject to role permissions. |
| `GET /api/orders/:id/track` | Owning customer | Stream `order_status` and `rider_location` events. |
| `GET /api/orders/:id/route` | Authorized order participant or admin | Get the delivery geometry. Add `?leg=pickup` for the assigned rider’s approach to the kitchen. |
| `POST /api/orders/:id/status` | Assigned rider | Send `{"status":"PICKED_UP"}` and later `{"status":"DELIVERED"}`. |
| `POST /api/support/ask` | Owning customer | Send `{"order_id":"<uuid>","question":"Why is it late?"}` to get an answer, facts, tool calls and delay evidence. |

Run this in the original shell after payment. Use your API client to prepare the order and send rider coordinates while the stream is open. The stream closes on delivery or cancellation.

```sh
curl -N "$BASE/api/orders/$ORDER_ID/track" \
  -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  -H 'Accept: text/event-stream'
```

Errors include an `error` object with `code`, `message` and `request_id`. Match the ID to the `X-Request-Id` response header when investigating a failure. A rate-limited request returns `429` with `Retry-After` in seconds.

### Payment webhook

`POST /api/payments/webhook` accepts the following event shape. Replace the example values with a unique event ID, an existing order ID and its exact total.

```json
{
  "id": "evt-example-001",
  "type": "payment.succeeded",
  "data": { "order_id": "a2d5fb10-6037-46c2-af25-4df2a5909bab", "amount": 12500 }
}
```

Send `X-Signature: t=<unix-seconds>,v1=<hex-digest>`. Compute the HMAC-SHA256 digest using `PAYMENT_WEBHOOK_SECRET` over the timestamp, a literal period and the **exact body bytes** sent. Changing whitespace after signing invalidates the signature. The default tolerance is 300 seconds. A duplicate event returns `409` without applying payment again. See the [working signer and replay check](server/scripts/check-live.js).

### Admin access

An operator with the matching database and JWT configuration can provision an expiring admin credential from `server/` using `npm run admin:provision -- --ttl 1800`. This creates an admin account and prints a token. Keep it private. The public evaluation hook cannot issue admin tokens.

The [admin console](https://tomato-live-om.onrender.com/admin) uses `GET /api/admin/orders`, `GET /api/admin/orders/:id/dispatch-decisions` and `GET /api/admin/orders/:id/delay-evidence`.

## Run from source

Use Node.js 24, npm, PostgreSQL and Redis with GEO, Lua, Pub/Sub and BullMQ support. For a fresh checkout, install both packages and copy the example settings.

```sh
git clone https://github.com/upadhyayom1/Tomato.git
cd Tomato
npm ci --prefix client
cd server
npm ci
cp .env.example .env
```

Edit the private `server/.env` created from [the server template](server/.env.example). Use separate development resources to keep fixtures out of the hosted database.

| Setting | Purpose |
| --- | --- |
| `PORT`, `NODE_ENV` | The example uses port 3000 and development mode. The hosted service supplies its port. |
| `DATABASE_URL` | Runtime PostgreSQL URL. Use Neon's pooled endpoint for the API and worker. |
| `DIRECT_URL` | Direct connection to the same database for Prisma migrations. Keep it in the migration environment. |
| `REDIS_URL` | Native Redis connection string. Production requires `rediss://`. BullMQ needs a Redis connection, so an Upstash REST token alone is insufficient. |
| `JWT_SECRET` | Private random signing secret of at least 32 characters. Default token lifetime is 3,600 seconds. |
| `PAYMENT_WEBHOOK_SECRET` | Shared with the mock provider. Use the evaluator's supplied value only on the evaluation service. |
| `DB_POOL_MAX`, `WORKER_CONCURRENCY` | PostgreSQL connections per process and simultaneous jobs per worker. Each defaults to 5. |
| `ENABLE_EVAL_ACTORS` | Set to `true` for the connected walkthrough and test payment helper. Defaults to `false`. |
| `SURGE_ENABLED` | Set to `true` on the worker to expand the search radius during shortages. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Optional server-side language model. Support can answer from verified data without a key. |
| `OSRM_BASE_URL` | Optional routing server override. The default public car routing service receives route coordinates. |

Generate the Prisma client, apply migrations to the intended database and build the frontend. Run these commands from `server/`.

```sh
npm run db:generate
npm run db:migrate
npm run build --prefix ../client
npm run combined
```

Open [the app](http://localhost:3000/) or [Swagger UI](http://localhost:3000/docs/) with the example port. The combined command starts the API and worker as separate processes. For watch mode, run `npm run dev` and `npm run worker:dev` in separate terminals in `server/`, plus `npm run dev` in `client/`. Vite proxies `/api` to port 3000 by default.

The [client settings](client/.env.example) default to `VITE_API_BASE_URL=/api` and `VITE_DEMO_MODE=false`. Anything prefixed with `VITE_` can reach the browser. Keep all credentials on the server.

## Verify the hosted API

From `server/`, set the matching webhook secret in the ignored `.env`. Each run writes persistent synthetic data. Let previous test riders go offline for at least 60 seconds between runs in the same area.

```sh
BASE=https://tomato-live-om.onrender.com
node --env-file=.env scripts/check-live.js "$BASE"
```

The [live check](server/scripts/check-live.js) creates a paid order, rejects unauthorized access and forged or repeated payments, races four accepts, checks two ETA values and verifies delivery. Expect one successful accept, three conflicts and a final `PASS` line.

For load testing, use a dedicated evaluation deployment with enough database and Redis quota. Run one profile at a time.

```sh
npm run simulate -- --url "$BASE" --profile default
npm run simulate -- --url "$BASE" --profile burst --poll-ms 2000 --max-drain-ms 90000
```

The [simulator](server/scripts/simulator/engine.js) sends 200 orders with 100 moving riders by default. The burst profile schedules 300 orders over 120 seconds. GPS runs on a separate five-second timer. For isolated development tests, `npm run test:races` runs the [dispatch race suite](server/tests/integration/dispatch-races-pg.test.js). The backend integration suite uses temporary services and requires PostgreSQL command-line tools and `redis-server` on `PATH`. Run `npm test` from the relevant package for its full suite.

### Hosted benchmark

On 27 December 2026 IST, [server revision 9d4ae99](https://github.com/upadhyayom1/Tomato/commit/9d4ae9977388a6c3f065ddc655b016aa76e4ad01) completed **300 of 300 simulated deliveries** with 100 moving riders. The client observed 300 distinct assignments, no duplicates, a maximum of two active orders per rider, and zero network or HTTP 5xx errors across 9,313 measured requests. Two deliberate conflicts returned `409`. SSE was measured separately.

| Time from the READY response | Median | 95th percentile |
| --- | ---: | ---: |
| First offer seen by a rider | 2.97 s | 4.73 s |
| Simulated delivery confirmed | 5.75 s | 7.94 s |

Setup through the final READY response took 127.07 seconds. Remaining deliveries finished in another 4.84 seconds. These figures include network and polling delays with accelerated pickup and delivery. The test measures this workload only. Daily throughput and uptime require longer observation.

## Deployment and monitoring

The hosted [Render service](https://tomato-live-om.onrender.com/) serves `client/dist` and starts both Node.js processes through [combined.js](server/src/combined.js). Build the client, install server dependencies, generate Prisma and run migrations before starting a compatible release. Set `NODE_ENV=production` and configure `TRUST_PROXY` for the actual proxy chain. Disable evaluation hooks and replace the test webhook secret before handling real orders.

- [Health](https://tomato-live-om.onrender.com/health) checks whether the HTTP process responds.
- [Readiness](https://tomato-live-om.onrender.com/ready) checks PostgreSQL and Redis. Worker progress requires a separate delivery check.
- [GitHub Actions](https://github.com/upadhyayom1/Tomato/actions/workflows/readiness.yml) schedules a readiness check every five minutes with one retry. Scheduled jobs can be delayed and the free instance may sleep.

See [architecture.md](architecture.md) for the workflow diagram, dispatch trade-offs, failure recovery and source links.
