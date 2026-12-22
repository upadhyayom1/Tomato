import express from 'express';
import { z } from 'zod';
import { AppError } from '../../errors/appError.js';
import { createAuthenticate, requireSelfParam } from '../auth/middleware.js';
import { ROLES } from '../auth/roles.js';
import { acceptOffer, listActiveOffersForRider } from '../dispatch/offers.js';
import { publishOrderUpdate } from '../tracking/hub.js';
import { recordRiderLocation } from './service.js';
import { validateRiderLocationInput } from './validation.js';

const offerIdSchema = z.uuid();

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

    router.post(
      '/:id/offers/:offerId/accept',
      authenticate,
      requireSelfParam('id', [ROLES.RIDER]),
      async (req, res) => {
        const parsedOfferId = offerIdSchema.safeParse(req.params.offerId);
        if (!parsedOfferId.success) {
          throw AppError.badRequest('INVALID_INPUT', 'Invalid offer id');
        }
        const result = await acceptOffer({
          prisma,
          riderId: req.actor.id,
          offerId: parsedOfferId.data,
          redis,
          city,
        });
        void publishOrderUpdate(redis, {
          city,
          orderId: result.order_id,
          status: result.order_status,
          riderId: result.rider_id,
        });
        res.status(200).json(result);
      },
    );
  }

  return router;
}
