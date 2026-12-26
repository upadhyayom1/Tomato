import { AppError } from '../../errors/appError.js';
import { presentCreatedOrder, presentOrderForRole } from './presenter.js';
import {
  markOrderStopCompleted,
  removeCancelledOrderFromRiderRoute,
} from '../dispatch/routeRepository.js';
import {
  applyOrderStatusTransition,
  cancelPendingOfferAndReleaseSlot,
  createOrderRecords,
  findActiveAssignmentForOrder,
  findIdempotencyRecord,
  findLatestAssignmentForOrder,
  findMenuItemsByIds,
  findOrderExists,
  findOrderForActor,
  findPendingOfferMetaForOrder,
  findRestaurantById,
  lockOrderForTransition,
  lockPaymentForOrder,
  lockRidersInOrder,
  releaseActiveAssignment,
} from './repository.js';
import { ROLES } from '../auth/roles.js';
import { resolveTransition } from './transitions.js';
import { MAX_PG_INT, computeOrderFingerprint } from './validation.js';

function idempotencyConflictError() {
  return AppError.conflict(
    'IDEMPOTENCY_KEY_REUSED',
    'Idempotency-Key was already used with a different request payload',
  );
}

export function isIdempotencyKeyConflict(err) {
  if (err?.code === '23505') return err.constraint === 'IdempotencyRecord_pkey';
  if (err?.code !== 'P2002') return false;

  const meta = err.meta ?? {};
  const target = meta.target;
  if (Array.isArray(target)) {
    return target.includes('customerId') && target.includes('key');
  }
  if (typeof target === 'string') {
    return target === 'IdempotencyRecord_pkey'
      || (target.includes('customerId') && target.includes('key'));
  }

  const adapterCause = meta.driverAdapterError?.cause;
  const constraint = adapterCause?.constraint;
  if (typeof constraint === 'string' && constraint === 'IdempotencyRecord_pkey') {
    return true;
  }
  if (Array.isArray(constraint?.fields)) {
    return constraint.fields.includes('customerId') && constraint.fields.includes('key');
  }
  if (typeof adapterCause?.originalMessage === 'string') {
    return adapterCause.originalMessage.includes('IdempotencyRecord_pkey');
  }

  return meta.modelName === 'IdempotencyRecord' && !constraint;
}

function replayIfMatching(record, fingerprint) {
  if (record.fingerprint !== fingerprint) {
    throw idempotencyConflictError();
  }
  return { order: record.response, replayed: true };
}

export function priceOrderItems({ restaurantId, requestedItems, menuItems }) {
  const menuById = new Map(menuItems.map(item => [item.id, item]));
  let total = 0n;
  const maxInt = BigInt(MAX_PG_INT);
  const pricedItems = [];

  for (const requested of requestedItems) {
    const menuItem = menuById.get(requested.menu_item_id);
    if (!menuItem) {
      throw AppError.badRequest('INVALID_INPUT', 'One or more menu items were not found');
    }
    if (menuItem.restaurantId !== restaurantId) {
      throw AppError.badRequest(
        'MIXED_RESTAURANT_ITEMS',
        'All order items must belong to the selected restaurant',
      );
    }

    const lineTotal = BigInt(menuItem.price) * BigInt(requested.quantity);
    if (lineTotal <= 0n || lineTotal > maxInt) {
      throw AppError.badRequest('INVALID_INPUT', 'Order total exceeds supported limit');
    }

    total += lineTotal;
    if (total > maxInt) {
      throw AppError.badRequest('INVALID_INPUT', 'Order total exceeds supported limit');
    }

    pricedItems.push({
      menuItemId: menuItem.id,
      name: menuItem.name,
      unitPrice: menuItem.price,
      quantity: requested.quantity,
    });
  }

  return { pricedItems, total: Number(total) };
}

export async function createOrder({ prisma, customerId, input, idempotencyKey }) {
  const fingerprint = computeOrderFingerprint(input);

  const existing = await findIdempotencyRecord(prisma, {
    customerId,
    key: idempotencyKey,
  });
  if (existing) {
    return replayIfMatching(existing, fingerprint);
  }

  try {
    const created = await prisma.sqlTransaction(async tx => {
      const restaurant = await findRestaurantById(tx, input.restaurantId);
      if (!restaurant) {
        throw AppError.notFound('NOT_FOUND', 'Restaurant not found');
      }

      const requestedIds = input.items.map(item => item.menu_item_id);
      const menuItems = await findMenuItemsByIds(tx, requestedIds);
      const { pricedItems, total } = priceOrderItems({
        restaurantId: input.restaurantId,
        requestedItems: input.items,
        menuItems,
      });

      return createOrderRecords(tx, {
        customerId,
        restaurantId: input.restaurantId,
        dropLat: input.dropoff.lat,
        dropLng: input.dropoff.lng,
        total,
        items: pricedItems,
        idempotencyKey,
        fingerprint,
        buildResponse: presentCreatedOrder,
      });
    });

    return { order: created.response ?? presentCreatedOrder(created), replayed: false };
  } catch (err) {
    if (!isIdempotencyKeyConflict(err)) {
      throw err;
    }

    // Read the winning record in a fresh query after the losing transaction rolled back.
    const winner = await findIdempotencyRecord(prisma, {
      customerId,
      key: idempotencyKey,
    });
    if (!winner) {
      throw err;
    }

    return replayIfMatching(winner, fingerprint);
  }
}

export async function getOrderForActor({ prisma, actor, orderId }) {
  const order = await findOrderForActor(prisma, actor, orderId);
  if (!order) {
    const exists = await findOrderExists(prisma, orderId);
    if (exists) {
      throw AppError.forbidden('FORBIDDEN', 'You do not have permission to access this resource');
    }
    throw AppError.notFound('NOT_FOUND', 'Order not found');
  }

  return presentOrderForRole(order, actor.role);
}

export async function transitionOrderStatus({ prisma, actor, orderId, targetStatus }) {
  return prisma.sqlTransaction(async tx => {
    // Follow global lock order: Order first, then Payment/Offer/Assignment as needed.
    const order = await lockOrderForTransition(tx, orderId);
    if (!order) {
      throw AppError.notFound('NOT_FOUND', 'Order not found');
    }

    const activeAssignment = await findActiveAssignmentForOrder(tx, orderId);
    let effectiveAssignedRiderId = activeAssignment?.riderId ?? null;
    if (
      !activeAssignment
      && actor.role === ROLES.RIDER
      && (order.status === 'DELIVERED' || order.status === 'CANCELLED')
    ) {
      // Let the rider who held this terminal order's assignment receive 409 on retries.
      const latestAssignment = await findLatestAssignmentForOrder(tx, orderId);
      if (latestAssignment?.riderId === actor.id) {
        effectiveAssignedRiderId = actor.id;
      }
    }

    const rule = resolveTransition({
      actor,
      order: {
        customerId: order.customerId,
        restaurantId: order.restaurantId,
        status: order.status,
        assignedRiderId: effectiveAssignedRiderId,
      },
      targetStatus,
    });

    if (rule.requiresPaid) {
      const payment = await lockPaymentForOrder(tx, orderId);
      if (!payment || payment.status !== 'SUCCEEDED') {
        throw AppError.conflict(
          'PAYMENT_REQUIRED',
          'Order payment must succeed before acceptance',
        );
      }
    }

    if (targetStatus === 'PICKED_UP' && activeAssignment) {
      // Accepting a second order replaces this rider's pending stops. Serialize
      // pickup with that rewrite to prevent reintroducing a completed pickup.
      await lockRidersInOrder(tx, [activeAssignment.riderId]);
      await markOrderStopCompleted(tx, { orderId, type: 'PICKUP' });
    } else if (targetStatus === 'DELIVERED' && activeAssignment) {
      await lockRidersInOrder(tx, [activeAssignment.riderId]);
      await markOrderStopCompleted(tx, { orderId, type: 'DROPOFF' });
      await releaseActiveAssignment(tx, {
        offerId: activeAssignment.offerId,
        riderId: activeAssignment.riderId,
      });
    } else if (targetStatus === 'CANCELLED') {
      const pendingOffer = await findPendingOfferMetaForOrder(tx, orderId);
      const riderIdsToLock = [
        ...(activeAssignment ? [activeAssignment.riderId] : []),
        ...(pendingOffer ? [pendingOffer.riderId] : []),
      ];
      // Lock all affected Rider rows in stable ID order after the Order lock.
      await lockRidersInOrder(tx, riderIdsToLock);
      if (activeAssignment) {
        await removeCancelledOrderFromRiderRoute(tx, {
          riderId: activeAssignment.riderId,
          orderId,
        });
        await releaseActiveAssignment(tx, {
          offerId: activeAssignment.offerId,
          riderId: activeAssignment.riderId,
        });
      }
      if (pendingOffer) {
        await cancelPendingOfferAndReleaseSlot(tx, {
          offerId: pendingOffer.id,
          riderId: pendingOffer.riderId,
        });
      }
    }

    const result = await applyOrderStatusTransition(tx, {
      orderId,
      previousStatus: order.status,
      nextStatus: targetStatus,
    });

    return {
      id: result.id,
      status: result.status,
      previous_status: result.previous_status,
      total: result.total,
      updated_at: result.updated_at,
    };
  });
}
