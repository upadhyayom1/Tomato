import { randomUUID } from 'node:crypto';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import { handleError, notFound } from './middleware/errors.js';
import { openapi } from './openapi.js';

export const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.locals.requestId = randomUUID();
  res.set('X-Request-Id', res.locals.requestId);
  next();
});

// Payment signatures cover the exact bytes, including whitespace.
app.post('/api/payments/webhook', express.raw({ type: 'application/json', inflate: false }));
app.use(express.json());

app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/openapi.json', (req, res) => res.json(openapi));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));

app.use(notFound);
app.use(handleError);
