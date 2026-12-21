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
