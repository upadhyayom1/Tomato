import express from 'express';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
import { createEvalActors, validateEvalActorsInput } from './service.js';

export function createEvaluationRouter({ prisma, redis, tokenService, rateLimitPolicies, rateLimitKeyPrefix }) {
  const router = express.Router();
  const limitEval = createRateLimitMiddleware({ redis, routeName: 'eval.actors', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });

  router.post('/actors', limitEval, async (req, res) => {
    const input = validateEvalActorsInput(req.body);
    const result = await createEvalActors({ prisma, tokenService, input });
    res.status(201).json(result);
  });

  return router;
}
