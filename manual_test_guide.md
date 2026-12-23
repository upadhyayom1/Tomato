# Tomato Live manual test guide

[Open Tomato](https://tomato-live-om.onrender.com/) · [OpenAPI](https://tomato-live-om.onrender.com/docs) · [Health](https://tomato-live-om.onrender.com/health) · [Readiness](https://tomato-live-om.onrender.com/ready)

Use fictional data. This public evaluation environment writes to Neon and Upstash. Payments are simulated. The free Render instance runs the web app, Express and BullMQ together. An idle instance may need time to wake. Check that readiness returns 200 before timing a test. If you see the sample fleet tour, click **Exit demo**.

## First delivery in one tab

Keep the tab foregrounded. The role switcher uses separate evaluation accounts in this tab. A fresh private window starts a different session. DevTools → Network → Fetch/XHR shows API responses. Keep tokens, headers and exported network captures private.

| Step | Action | What to verify |
| --- | --- | --- |
| 1 | As Customer, add Paneer Roll and Veg Biryani, then open Cart. Try the quantity buttons and Adjust on map. Choose Leave payment pending. | One of each costs ₹375. Removing everything hides checkout. |
| 2 | Place the order. Record its short ID. | Placed and Payment pending. The POST response contains a full UUID, PLACED and total 37500 for the combo. |
| 3 | Open Restaurant before paying. Return to Customer → Orders → Pay test order. | Acceptance is blocked until payment. The test provider confirms payment. The order still needs kitchen acceptance. |
| 4 | Restaurant → Accept Order → Preparing → Mark Ready. | Preparing, then Ready. A rider ping starts and you can switch to Rider using the top bar. Dispatch runs asynchronously. |
| 5 | Click Accept Delivery promptly, then Confirm Pickup. | Assigned appears before pickup. The API keeps READY until PICKED_UP. Offers expire 30 seconds after creation. |
| 6 | Wait 10–15 seconds. Switch to Customer → Live tracking. Expand the map, then press Escape. | GPS timestamp advances, bike moves and ETA updates. Minutes are rounded. The line between the pickup and drop-off is approximate. The browser generates five-second pings on a simulated 90-second trip. |
| 7 | Open Order help and ask both questions. | Compare status, location or delay explanation with the order and admin evidence. The deployment uses the verified-data fallback without an LLM key. |
| 8 | Switch to Rider → Mark as Delivered → Confirm delivered. Return to Customer and refresh. | Delivered persists, tracking ends, capacity is released. Select earlier orders under Orders. |
| 9 | Toggle light and dark modes and test a narrow phone window. | Dishes reflow into a narrow grid. Check navigation, cart, map, order actions and dialog close controls. |

Try a second order and cancel as Customer before acceptance. Try a third, pay, accept and cancel as Restaurant. Both should stay Cancelled after refresh. A customer may cancel only PLACED, the restaurant may also cancel ACCEPTED and an admin may also cancel READY. Finish any picked-up trips before resetting. Reset in the top bar clears browser accounts only. Tokens normally expire after one hour.

## Admin and dispatch history

From a private terminal with the matching server/.env and installed dependencies, run the following from the repository root. It provisions an admin and prints a short-lived token. Do not share the output.

```sh
cd server
npm run admin:provision -- --ttl 1800
```

1. Select Admin → Admin sign in → Open console after entering your token. Use only the token value. Confirm the latest 50 orders, then open the recorded ID.
2. Compare delay category, summary, decision times, search radius, surge state and added detour. An order cancelled before dispatch can have empty history.
3. On a disposable order you own, test admin cancellation before pickup. Refresh to check the terminal status. Sign out. Reload should also require sign-in.
4. Verify that a customer JWT cannot open the console. Never place an admin JWT in a URL, frontend config or Git.

## Repeatable hosted checks

Run these commands from server/ with Node 24 and the deployment's matching payment secret in .env. Each run creates persistent fixtures. Let previous riders go offline for 60 seconds between independent runs near the same location.

```sh
BASE=https://tomato-live-om.onrender.com
node --env-file=.env scripts/check-live.js "$BASE"
npm run simulate -- --url "$BASE" --orders 6 --riders 4 --customers 3 --restaurants 2 --arrival-seconds 10 --poll-ms 1000 --max-drain-ms 60000
```

The first command exercises ownership, unpaid rejection, a signed webhook and replay, dispatch, pickup, SSE, support and delivery. Check each expected HTTP status in [the script](server/scripts/check-live.js). The simulator should report zero failed and remaining orders and true contract checks. The hosted six-order sample finished 6/6 with zero retries. Observed offer p50/p95 was 3397/4560 ms, completion p50/p95 was 5688/6879 ms and first SSE event was 515 ms. These include network and polling delays. This sample cannot establish uptime or peak capacity.

## Direct API tests

Use the OpenAPI schemas or an API client. Paths below are relative to /api. Send JSON and use the appropriate actor's Bearer token. Keep the returned IDs and tokens private.

1. POST /eval/actors with the following body. Record both customers, both riders and the restaurant.

```json
{"riders":2,"restaurants":1,"customers":2,"near":{"lat":19.076,"lng":72.8777},"rider_capacity":2}
```

2. GET /restaurants/{restaurantId}/menu. Copy one item ID. POST /orders as customer A with a fresh Idempotency-Key header and the following body.

```json
{"restaurant_id":"REPLACE_UUID","items":[{"menu_item_id":"REPLACE_UUID","quantity":1}],"dropoff":{"lat":19.084,"lng":72.881}}
```

3. Repeat with the same key and body. Expect the same ID. Change quantity with the same key for 409. With a new key try quantity zero for a validation error. Check that errors have error.code and error.message.
4. GET /orders/{id} without a token for 401 and as customer B for 403. Try customer B on tracking and support too. POST /orders/{id}/status as restaurant with `{"status":"ACCEPTED"}` before payment for 409. Try skipping directly to DELIVERED.
5. Use the following command from server/ after replacing the UUID and total. It signs the exact bytes sent. Use a fresh event ID per payment. To test rejection, change one signature digit before sending, or subtract 600 from the timestamp before signing. Check that failed attempts leave payment pending. Run the valid version once and expect 200 followed by 409 for replay.

```sh
ORDER_ID=REPLACE_UUID TOTAL=12500 node --env-file=.env --input-type=module <<'JS'
import { createHmac, randomUUID } from 'node:crypto'
const body = JSON.stringify({id:randomUUID(),type:'payment.succeeded',
  data:{order_id:process.env.ORDER_ID,amount:Number(process.env.TOTAL)}})
const t = Math.floor(Date.now()/1000)
const sig = createHmac('sha256',process.env.PAYMENT_WEBHOOK_SECRET).update(t+'.'+body).digest('hex')
for (let i=0;i<2;i++) {
  const response = await fetch('https://tomato-live-om.onrender.com/api/payments/webhook',{
    method:'POST',headers:{'Content-Type':'application/json','X-Signature':'t='+t+',v1='+sig},body})
  console.log(response.status)
}
JS
```

6. Send ACCEPTED as restaurant. POST /riders/{id}/location as each rider with the near coordinates for rider A and longitude 72.884 for B. Repeat pings every five seconds. Mark READY as restaurant. Poll GET /riders/{id}/offers as each rider. The nearest eligible rider should receive the matching offer first.
7. Let that offer expire while maintaining pings. After 31 seconds try POST /riders/{id}/offers/{offer_id}/accept with the old ID. Expect rejection and eventually a new offer for B. Accept the current offer promptly. Send the acceptance twice in parallel to check that only one assignment exists.
8. As customer A, open the stream in a second terminal with BASE, ORDER_ID and CUSTOMER_TOKEN set privately.

```sh
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" "$BASE/api/orders/$ORDER_ID/track"
```

9. As the assigned rider send PICKED_UP, then move latitude toward 19.084 and longitude toward 72.881. Check order_status and rider_location events and eta_seconds. Reconnect for a fresh snapshot. As customer A, POST /support/ask with `{"order_id":"REPLACE_UUID","question":"Why is it late?"}` and compare with Admin. Send DELIVERED as rider. The stream should close. Further status changes should fail.

## Edge cases and bonus features

| Scenario | How to check |
| --- | --- |
| Offline rider | Stop A's pings for over 60 seconds before making another order ready. Keep B online. A should be skipped even if closer. |
| Capacity and batching | In one browser session accept a first offer without picking up. Create a second order to the same area, pay and repeat through acceptance. Check both IDs in Orders and the second acceptance response. A compatible route can have two orders. A third cannot use the full rider. Finish both in the itinerary. |
| Route compatibility | Use the API to vary pickup distance or drop-off direction. Pickup separation above 1500 m or added detour above 300 s should prevent pairing. Check Admin dispatch history. |
| Surge | In an isolated area mark several orders ready with no online supply. Look for surge and radius expansion from 5 km toward 10 km in dispatch history. Bring a rider online and finish orders or cancel the fixtures as admin. |
| Rate limits | Inspect X-RateLimit-Limit and X-RateLimit-Remaining. In an isolated test, exceed 60 location pings per minute for one test rider. Expect 429 RATE_LIMITED and Retry-After. Resume after reset. |
| Concurrency | Run npm run test:races only with an isolated test database. Never run reset or database fixture scripts against the shared Neon database. |

For the full simulator, use a dedicated evaluation deployment with adequate database and Redis quotas. From server/ set BASE to that deployment. Run one profile at a time. The default uses 200 orders and 100 moving riders. Burst schedules 300 orders over 120 seconds. Record arrival and drain separately. Check the database as well as HTTP outcomes.

```sh
npm run simulate -- --url "$BASE" --profile default
npm run simulate -- --url "$BASE" --profile burst
```

Run these read-only queries in Neon after all fixtures settle. Expect no rows in either result.

```sql
SELECT "orderId", count(*) FROM "Assignment" GROUP BY "orderId" HAVING count(*) > 1;

SELECT id, active, reserved, capacity FROM "Rider" r
WHERE active + reserved > capacity
   OR active <> (SELECT count(*) FROM "Assignment" a WHERE a."riderId" = r.id AND a."releasedAt" IS NULL)
   OR reserved <> (SELECT count(*) FROM "Offer" f WHERE f."riderId" = r.id AND f.status = 'PENDING');
```

## Troubleshooting and deployment

- **No offer** — Check Rider → Offline to go online, selected order, payment, remaining capacity and Admin history. Other sessions near the same pickup can receive offers. A late acceptance cannot revive an expired offer.
- **Stale map** — Keep the tab visible, check five-second location requests, then refresh the selected order. After reloading, restart pings from Rider.
- **401 or 403** — Check ownership, token expiry and selected role. Reset only after completing or cancelling outstanding trips.
- **503 or slow first request** — Check /ready and Render logs for dependency errors. Record the time, request ID and status. Avoid sharing secrets or raw request headers.
- **Deploy changes** — Render auto-deploy is off. Build the client, generate Prisma and apply pending migrations privately from server/ with npm run db:migrate before deploying compatible code. Use Manual Deploy on tomato-live-om and verify the Git commit, /ready, /docs and the delivery flow. DIRECT_URL stays local.
- **Evaluation only** — Actor minting and simulated checkout require ENABLE_EVAL_ACTORS. Disable them and replace the shared test webhook secret before real use. The browser walkthrough depends on those hooks.
