# Tomato Live

Module 01 provides the Express API foundation. Use Node.js 22.13+ and npm.

```sh
npm ci
npm test
PORT=3000 npm start
```

Alternatively, set PORT in a local .env file and run npm run dev for watch mode.
Only PORT is required at this stage. The database and queue are planned for later modules.

- [GET /health](http://localhost:3000/health) checks HTTP process liveness.
- [Swagger UI](http://localhost:3000/docs) documents implemented endpoints.
- [OpenAPI JSON](http://localhost:3000/openapi.json) exposes the contract.

Every response includes X-Request-Id. API errors include the same ID in
`{"error":{"code":"NOT_FOUND","message":"Route not found","request_id":"…"}}`.

The Express app is separate from the listening server so integration tests can
exercise the middleware on an ephemeral port without starting the production process.

## Logging

Use src/logger.js once at the boundary handling a failure. Throw errors from
services and let the Express error middleware log them. JSON lines go to stdout
for info and stderr for warnings (4xx) and errors (5xx or startup failures).
Match request_id with X-Request-Id. Use fixed event names and error codes.
Keep raw exceptions, bodies, URLs, credentials and headers out of logs.

## Data model

A user owns a customer, restaurant or rider profile. Admins need no profile.
A customer places orders with one restaurant. Each order has price snapshots,
status history, a payment with provider events and a creation retry record.
An order can receive successive rider offers. An accepted offer connects the
order and rider to an assignment. Outbox events belong to the order and are
written in the same transaction as the business change.

## Database checks

Run `npm run db:validate` and `npm run db:generate` after schema changes.
Run `npm run test:db` on macOS or Linux with initdb, pg_ctl and psql on PATH.
It creates a temporary PostgreSQL cluster, applies the migration, exercises
constraints, rolls back the fixtures and stops the cluster. No Neon account is
needed for these tests. For deployment, use the direct Neon URL in DIRECT_URL
for `npm run db:migrate` and reserve the pooled DATABASE_URL for runtime.

Amounts are integer minor units. The SQL migration adds checks and partial
unique indexes. Review future migrations for these guards. The capacity check
bounds rider counters. Dispatch transactions must still update counters and
offer or assignment rows together under locks to keep them synchronized.
