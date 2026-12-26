import { roadEta, pickupSeconds } from './roads.js';
import express from 'express';
import { AppError } from '../../errors/appError.js';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
import { orderOwnerWhere } from '../auth/authorization.js';
import { createAuthenticate } from '../auth/middleware.js';
import { findOrderExists } from '../orders/repository.js';
import { validateOrderId } from '../orders/validation.js';
import { DEFAULT_CITY } from '../riders/keys.js';
import { getRiderLocation } from '../riders/locationIndex.js';
import { computePerOrderRouteEtas } from '../dispatch/batching.js';
import { loadPendingRouteStopsForOrder } from '../dispatch/routeRepository.js';
import { calculateOrderEta } from './eta.js';

const TERMINAL_STATUSES = new Set(['DELIVERED', 'CANCELLED']);
const MAX_BUFFERED_EVENTS = 50;
const DEFAULT_HEARTBEAT_MS = 15_000;

function formatSseEvent(eventName, data) {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function loadOrderSnapshot(prisma, orderId) {
  return prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      customerId: true,
      status: true,
      dropLat: true,
      dropLng: true,
      restaurant: { select: { lat: true, lng: true } },
      offers: {
        where: { assignment: { is: { releasedAt: null } } },
        take: 1,
        select: { riderId: true },
      },
    },
  });
}

export function createTrackingRouter({
  prisma,
  redis,
  trackingHub,
  tokenService,
  city = DEFAULT_CITY,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
  rateLimitPolicies,
  rateLimitKeyPrefix,
}) {
  const router = express.Router();
  const authenticate = createAuthenticate(tokenService);
  const limitTrack = createRateLimitMiddleware({ redis, routeName: 'orders.track', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });

  router.get('/:id/track', authenticate, limitTrack, async (req, res) => {
    const orderId = validateOrderId(req.params.id);
    const ownerWhere = orderOwnerWhere(req.actor, orderId);

    const owned = await prisma.order.findFirst({
      where: ownerWhere,
      select: { id: true },
    });
    if (!owned) {
      const exists = await findOrderExists(prisma, orderId);
      if (exists) {
        throw AppError.forbidden('FORBIDDEN', 'You do not have permission to access this resource');
      }
      throw AppError.notFound('NOT_FOUND', 'Order not found');
    }

    let closed = false;
    let buffering = true;
    let terminal = false;
    let currentRiderId = null;
    let lastObservedAtMs = 0;
    let unsubscribeOrder = null;
    let unsubscribeRider = null;
    let heartbeatTimer = null;
    let refreshInFlight = false;
    let refreshQueued = false;
    const buffer = [];

    function cleanup() {
      if (closed) return;
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      unsubscribeRider?.();
      unsubscribeRider = null;
      unsubscribeOrder?.();
      unsubscribeOrder = null;
      buffer.length = 0;
    }

    function safeWrite(chunk) {
      if (closed || res.writableEnded || res.destroyed) return false;
      try {
        if (!res.write(chunk)) {
          cleanup();
          res.end();
          return false;
        }
        return true;
      } catch {
        cleanup();
        return false;
      }
    }

    async function emitRiderLocation({ orderStatus, pickup, dropoff, location }) {
      if (terminal || !location) return;
      const observedAtMs = location.observedAtMs;
      if (typeof observedAtMs !== 'number' || observedAtMs <= lastObservedAtMs) return;

      const baseEta = calculateOrderEta({
        orderStatus,
        pickup,
        dropoff,
        riderLocation: location,
      });
      if (!baseEta.available) return;

      // Use planned multi-stop route ETA when available without exposing sibling order details.
      let etaSeconds = baseEta.eta_seconds;
      const routeInfo = await loadPendingRouteStopsForOrder(prisma, orderId).catch(() => null);
      if (routeInfo && routeInfo.stops.length > 0) {
        const perOrder = computePerOrderRouteEtas({
          riderLocation: { lat: location.lat, lng: location.lng },
          pendingStops: routeInfo.stops,
        });
        if (typeof perOrder[orderId] === 'number') {
          etaSeconds = roadEta(orderId, location, routeInfo.stops, perOrder[orderId], routeInfo.riderId);
        }
      }

      if (closed || terminal || observedAtMs <= lastObservedAtMs) return;
      lastObservedAtMs = observedAtMs;
      safeWrite(formatSseEvent('rider_location', {
        order_id: orderId,
        lat: location.lat,
        lng: location.lng,
        eta_seconds: etaSeconds,
        pickup_eta_seconds: orderStatus === 'READY'
          ? pickupSeconds(orderId, routeInfo?.riderId, location, pickup) : null,
        observed_at: new Date(observedAtMs).toISOString(),
        calculated_at: baseEta.calculated_at,
      }));
    }

    let snapshot = null;

    function handleLocationEvent(msg) {
      if (closed || terminal) return;
      if (buffering) {
        if (buffer.length >= MAX_BUFFERED_EVENTS) {
          // Coalesce older location updates to bound per-client memory.
          const firstLoc = buffer.findIndex(item => item.kind === 'location');
          if (firstLoc >= 0) buffer.splice(firstLoc, 1);
          else buffer.shift();
        }
        buffer.push({ kind: 'location', msg });
        return;
      }
      if (!snapshot || msg.rider_id !== currentRiderId) return;
      // Recheck ownership of the active trip even if Pub/Sub missed a terminal event.
      refreshStream();
    }

    function refreshStream() {
      refreshAuthoritativeState().catch(() => {
        cleanup();
        if (!res.writableEnded) res.end();
      });
    }

    async function bindRider(riderId) {
      if (closed || terminal) return;
      if (riderId === currentRiderId) return;
      unsubscribeRider?.();
      unsubscribeRider = null;
      currentRiderId = riderId;
      lastObservedAtMs = 0;

      if (riderId) {
        const unsub = await trackingHub.subscribeRider(riderId, handleLocationEvent);
        if (closed || terminal || currentRiderId !== riderId) {
          unsub();
        } else {
          unsubscribeRider = unsub;
        }
      }
    }

    async function refreshAuthoritativeState() {
      if (closed || terminal) return;
      if (refreshInFlight) {
        refreshQueued = true;
        return;
      }
      refreshInFlight = true;
      try {
        do {
          refreshQueued = false;
          const latest = await loadOrderSnapshot(prisma, orderId);
          if (!latest || closed) {
            cleanup();
            if (!res.writableEnded) res.end();
            return;
          }

          const statusChanged = !snapshot || snapshot.status !== latest.status;
          snapshot = latest;
          const assignedRiderId = latest.offers?.[0]?.riderId ?? null;

          if (TERMINAL_STATUSES.has(latest.status)) {
            terminal = true;
            safeWrite(formatSseEvent('order_status', {
              order_id: orderId,
              status: latest.status,
            }));
            cleanup();
            if (!res.writableEnded) res.end();
            return;
          }

          await bindRider(assignedRiderId);
          if (statusChanged) {
            safeWrite(formatSseEvent('order_status', {
              order_id: orderId,
              status: latest.status,
            }));
          }

          if (assignedRiderId && redis) {
            const location = await getRiderLocation(redis, { city, riderId: assignedRiderId }).catch(() => null);
            if (location && location.fresh) {
              await emitRiderLocation({
                orderStatus: latest.status,
                pickup: latest.restaurant,
                dropoff: { lat: latest.dropLat, lng: latest.dropLng },
                location,
              });
            }
          }
        } while (refreshQueued && !closed && !terminal);
      } finally {
        refreshInFlight = false;
      }
    }

    function handleOrderEvent(msg) {
      if (closed || terminal) return;
      if (buffering) {
        if (buffer.length < MAX_BUFFERED_EVENTS) {
          buffer.push({ kind: 'order', msg });
        }
        return;
      }
      refreshStream();
    }

    // Subscribe BEFORE reading the initial snapshot so no update falls between read and subscribe.
    try {
      unsubscribeOrder = await trackingHub.subscribeOrder(orderId, handleOrderEvent);
    } catch {
      throw new AppError(503, 'REDIS_UNAVAILABLE', 'Tracking service is temporarily unavailable');
    }

    req.once('close', cleanup);
    res.once('close', cleanup);

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    await refreshAuthoritativeState();
    if (closed || terminal) return;

    buffering = false;
    const pending = buffer.splice(0);
    let sawOrderEvent = false;
    for (const item of pending) {
      if (item.kind === 'order') sawOrderEvent = true;
      else if (item.kind === 'location') handleLocationEvent(item.msg);
    }
    if (sawOrderEvent && !closed && !terminal) {
      await refreshAuthoritativeState();
    }

    if (!closed && !terminal) {
      heartbeatTimer = setInterval(() => {
        refreshStream();
        safeWrite(': heartbeat\n\n');
      }, heartbeatMs);
      heartbeatTimer.unref?.();
    }
  });

  return router;
}
