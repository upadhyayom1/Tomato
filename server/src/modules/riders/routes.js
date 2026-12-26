import express from 'express';
import { z } from 'zod';
import { AppError } from '../../errors/appError.js';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
import { createAuthenticate, requireSelfParam } from '../auth/middleware.js';
import { ROLES } from '../auth/roles.js';
import { acceptOffer, createOfferInbox } from '../dispatch/offers.js';
import { publishOrderUpdate } from '../tracking/hub.js';
import { recordRiderLocation } from './service.js';
import { validateRiderLocationInput } from './validation.js';

const offerIdSchema = z.uuid();

export function createRidersRouter({ redis, prisma, tokenService, city, rateLimitPolicies, rateLimitKeyPrefix }) {
  const router = express.Router();
  const authenticate = createAuthenticate(tokenService);
  const limitLocation = createRateLimitMiddleware({ redis, routeName: 'riders.location', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });
  const limitOffers = createRateLimitMiddleware({ redis, routeName: 'riders.offers', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });
  const limitAccept = createRateLimitMiddleware({ redis, routeName: 'riders.accept', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });

  if (redis) {
    router.post(
      '/:id/location',
      authenticate,
      limitLocation,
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
    const inbox = createOfferInbox(prisma);
    router.get(
      '/:id/offers',
      authenticate,
      limitOffers,
      requireSelfParam('id', [ROLES.RIDER]),
      async (req, res) => {
        const result = await inbox(req.actor.id, req.query.expiry === 'true');
        res.status(200).json(result);
      },
    );

    router.post(
      '/:id/offers/:offerId/accept',
      authenticate,
      limitAccept,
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
