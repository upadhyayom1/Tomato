import express from 'express';
import { createEvalActors, validateEvalActorsInput } from './service.js';

export function createEvaluationRouter({ prisma, tokenService }) {
  const router = express.Router();

  router.post('/actors', async (req, res) => {
    const input = validateEvalActorsInput(req.body);
    const result = await createEvalActors({ prisma, tokenService, input });
    res.status(201).json(result);
  });

  return router;
}
