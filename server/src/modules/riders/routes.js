import express from 'express';
import { createAuthenticate, requireSelfParam } from '../auth/middleware.js';
import { ROLES } from '../auth/roles.js';
import { listActiveOffersForRider } from '../dispatch/offers.js';
import { recordRiderLocation } from './service.js';
import { validateRiderLocationInput } from './validation.js';

export function createRidersRouter({ redis, prisma, tokenService, city }) {
  const router = express.Router();
  const authenticate = createAuthenticate(tokenService);

  if (redis) {
    router.post(
      '/:id/location',
      authenticate,
      requireSelfParam('id', [ROLES.RIDER]),
      async (req, res) => {
        const { lat, lng } = validateRiderLocationInput(req.body);
        const result = await recordRiderLocation({
          redis,
          riderId: req.actor.id,
          lat,
          lng,
          city,
        });
        res.status(200).json(result);
      },
    );
  }

  if (prisma) {
    router.get(
      '/:id/offers',
      authenticate,
      requireSelfParam('id', [ROLES.RIDER]),
      async (req, res) => {
        const result = await listActiveOffersForRider(prisma, req.actor.id);
        res.status(200).json(result);
      },
    );
  }

  return router;
}
