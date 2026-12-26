import { cachedRoad, roadEta } from '../tracking/roads.js';
import { summarizeDispatchDecisions } from '../dispatch/decisions.js';
import { DEFAULT_CITY } from '../riders/keys.js';
import { getRiderLocation } from '../riders/locationIndex.js';
import { computePerOrderRouteEtas } from '../dispatch/batching.js';
import { loadPendingRouteStopsForOrder } from '../dispatch/routeRepository.js';
import { calculateOrderEta, haversineDistanceMeters, estimateEtaSecondsFromDistance } from '../tracking/eta.js';
import { DEFAULT_DELAY_THRESHOLDS, classifyDelayEvidence } from './delays.js';

// All tools are closed over the verified (actor, orderId) scope so no caller or LLM can switch targets.
export function createSupportTools({
  prisma,
  redis,
  city = DEFAULT_CITY,
  orderId,
  thresholds = DEFAULT_DELAY_THRESHOLDS,
  nowMs = Date.now(),
}) {
  const toolCalls = [];
  let cachedOrder = null;
  let cachedLocation = null;
  let redisHealthy = Boolean(redis);

  function record(name) {
    toolCalls.push({ tool: name, called_at: new Date().toISOString() });
  }

  async function loadScopedOrder() {
    if (cachedOrder) return cachedOrder;
    // Cache the in-flight promise before any of the three concurrent tools yields.
    // Prisma queries are lazy thenables. Share a single execution across tools.
    cachedOrder = Promise.resolve(prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        dropLat: true,
        dropLng: true,
        createdAt: true,
        restaurant: { select: { lat: true, lng: true } },
        payment: { select: { status: true } },
        history: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { status: true, createdAt: true },
        },
        offers: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            status: true,
            createdAt: true,
            expiresAt: true,
            riderId: true,
            assignment: { select: { assignedAt: true, releasedAt: true } },
          },
        },
        events: {
          where: { type: 'ORDER_READY' },
          orderBy: [{ createdAt: 'desc' }],
          take: 10,
          select: { type: true, payload: true, createdAt: true },
        },
        dispatchDecisions: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 50,
          select: {
            radiusMeters: true,
            batchRejectedCount: true,
            surgeActive: true,
            outcome: true,
            reason: true,
          },
        },
      },
    }));
    return cachedOrder;
  }

  async function getOrderState() {
    record('getOrderState');
    const order = await loadScopedOrder();
    if (!order) return null;
    const activeOffer = order.offers.find(o => o.assignment && o.assignment.releasedAt === null) ?? null;
    return {
      order_id: order.id,
      status: order.status,
      payment_status: order.payment?.status ?? null,
      assigned: Boolean(activeOffer),
      history: order.history.map(h => ({ status: h.status, at: h.createdAt.toISOString() })),
      created_at: order.createdAt.toISOString(),
    };
  }

  async function getDispatchHistory() {
    record('getDispatchHistory');
    const order = await loadScopedOrder();
    if (!order) return null;

    // Aggregate without exposing candidate rider IDs to customers.
    const counts = { total: order.offers.length, expired: 0, pending: 0, accepted: 0, cancelled: 0 };
    for (const offer of order.offers) {
      if (offer.status === 'EXPIRED') counts.expired += 1;
      else if (offer.status === 'PENDING') counts.pending += 1;
      else if (offer.status === 'ACCEPTED') counts.accepted += 1;
      else if (offer.status === 'CANCELLED') counts.cancelled += 1;
    }

    const activeOffer = order.offers.find(o => o.assignment && o.assignment.releasedAt === null) ?? null;
    const decisionSummary = summarizeDispatchDecisions(order.dispatchDecisions ?? []);
    return {
      order_id: order.id,
      offer_counts: counts,
      attempts: order.offers.map(o => ({
        status: o.status,
        created_at: o.createdAt.toISOString(),
        expires_at: o.expiresAt.toISOString(),
      })),
      assigned: Boolean(activeOffer),
      shortage_retry_count: Math.max(
        order.events.filter(e => e.payload?.reason === 'NO_ELIGIBLE_RIDERS').length,
        decisionSummary.no_eligible_count,
      ),
      decision_summary: decisionSummary,
    };
  }

  async function getEta() {
    record('getEta');
    const order = await loadScopedOrder();
    if (!order) return null;

    const activeOffer = order.offers.find(o => o.assignment && o.assignment.releasedAt === null) ?? null;
    if (!activeOffer) {
      const result = calculateOrderEta({
        orderStatus: order.status,
        pickup: order.restaurant,
        dropoff: { lat: order.dropLat, lng: order.dropLng },
        riderLocation: null,
        nowMs,
      });
      if (['PLACED', 'ACCEPTED', 'READY'].includes(order.status)) {
        const distance = haversineDistanceMeters(order.restaurant, { lat: order.dropLat, lng: order.dropLng });
        const road = cachedRoad(orderId);
        result.travel_seconds = road
          ? estimateEtaSecondsFromDistance(road.distance, { roadMultiplier: 1 })
          : estimateEtaSecondsFromDistance(distance);
      }
      return result;
    }

    if (!redis) {
      redisHealthy = false;
      return {
        available: false,
        eta_seconds: null,
        distance_meters: null,
        fresh: false,
        reason: 'LOCATION_STORAGE_UNAVAILABLE',
        calculated_at: new Date(nowMs).toISOString(),
      };
    }

    try {
      cachedLocation = await getRiderLocation(redis, {
        city,
        riderId: activeOffer.riderId,
        nowMs,
      });
      redisHealthy = true;
    } catch {
      redisHealthy = false;
      return {
        available: false,
        eta_seconds: null,
        distance_meters: null,
        fresh: false,
        reason: 'LOCATION_STORAGE_UNAVAILABLE',
        calculated_at: new Date(nowMs).toISOString(),
      };
    }

    const eta = calculateOrderEta({
      orderStatus: order.status,
      pickup: order.restaurant,
      dropoff: { lat: order.dropLat, lng: order.dropLng },
      riderLocation: cachedLocation,
      nowMs,
    });
    if (eta.available && cachedLocation) {
      const route = await loadPendingRouteStopsForOrder(prisma, orderId).catch(() => null);
      if (route?.stops.length && route.riderId === activeOffer.riderId) {
        const times = computePerOrderRouteEtas({ riderLocation: cachedLocation, pendingStops: route.stops });
        eta.eta_seconds = roadEta(orderId, cachedLocation, route.stops, times[orderId] ?? eta.eta_seconds, route.riderId);
      }
    }
    return eta;
  }

  async function getDelayEvidence() {
    const order = await loadScopedOrder();
    if (!order) return null;
    const activeOffer = order.offers.find(o => o.assignment && o.assignment.releasedAt === null) ?? null;
    if (activeOffer && cachedLocation === null && redis) {
      try {
        cachedLocation = await getRiderLocation(redis, {
          city,
          riderId: activeOffer.riderId,
          nowMs,
        });
        redisHealthy = true;
      } catch {
        redisHealthy = false;
      }
    }

    return classifyDelayEvidence({
      order,
      history: order.history,
      offers: order.offers,
      assignedRiderId: activeOffer?.riderId ?? null,
      assignedAtMs: activeOffer?.assignment?.assignedAt?.getTime() ?? null,
      riderLocation: cachedLocation,
      redisHealthy,
      recentOutboxEvents: order.events,
      dispatchDecisions: order.dispatchDecisions ?? [],
      nowMs,
      thresholds,
    });
  }

  return {
    toolCalls,
    tools: { getOrderState, getDispatchHistory, getEta },
    getDelayEvidence,
  };
}
