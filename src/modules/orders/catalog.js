import express from 'express';
import { z } from 'zod';
import { AppError } from '../../errors/appError.js';
import { DEFAULT_CURRENCY } from '../evaluation/service.js';

const restaurantIdSchema = z.uuid();

export function createCatalogRouter({ prisma }) {
  const router = express.Router();

  router.get('/:id/menu', async (req, res) => {
    const parsedId = restaurantIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      throw AppError.badRequest('INVALID_INPUT', 'Invalid restaurant id');
    }

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: parsedId.data },
      select: {
        id: true,
        menu: {
          orderBy: { id: 'asc' },
          select: { id: true, name: true, price: true },
        },
      },
    });

    if (!restaurant) {
      throw AppError.notFound('NOT_FOUND', 'Restaurant not found');
    }

    res.json({
      restaurant_id: restaurant.id,
      currency: DEFAULT_CURRENCY,
      items: restaurant.menu,
    });
  });

  return router;
}
