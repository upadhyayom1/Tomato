import { DISPATCH_QUEUE } from '../../infrastructure/queues/dispatchQueue.js';
import { log } from '../../logger.js';
import { DEFAULT_CITY, RIDER_MAX_AGE_MS } from '../riders/keys.js';
import { findGeoCandidatesWithFreshness } from '../riders/locationIndex.js';

export const DEFAULT_SURGE_CELL_DEGREES = 0.02;
export const DEFAULT_BASE_RADIUS_METERS = 5_000;
export const DEFAULT_MAX_RADIUS_METERS = 10_000;
export const DEFAULT_SURGE_RADIUS_STAGES = Object.freeze([5_000, 7_500, 10_000]);
export const DEFAULT_SURGE_ENTER_RATIO = 2.0;
export const DEFAULT_SURGE_EXIT_RATIO = 1.3;
export const DEFAULT_SURGE_STATE_TTL_SECONDS = 300;
export const DEFAULT_SURGE_SUPPLY_SCAN_LIMIT = 500;

export function areaKeyForPoint({ lat, lng }, cellDegrees = DEFAULT_SURGE_CELL_DEGREES) {
  const latCell = Math.floor(lat / cellDegrees);
  const lngCell = Math.floor(lng / cellDegrees);
  return `${latCell}:${lngCell}`;
}

export function areaBoundsForPoint({ lat, lng }, cellDegrees = DEFAULT_SURGE_CELL_DEGREES) {
  const latCell = Math.floor(lat / cellDegrees);
  const lngCell = Math.floor(lng / cellDegrees);
  return {
    areaKey: `${latCell}:${lngCell}`,
    minLat: latCell * cellDegrees,
    maxLat: (latCell + 1) * cellDegrees,
    minLng: lngCell * cellDegrees,
    maxLng: (lngCell + 1) * cellDegrees,
  };
}

export function surgeStateKey(city = DEFAULT_CITY, areaKey) {
  return `surge:${city}:area:${areaKey}`;
}

export function normalizeRadiusStages({
  baseRadiusMeters = DEFAULT_BASE_RADIUS_METERS,
  radiusStages = DEFAULT_SURGE_RADIUS_STAGES,
  maxRadiusMeters = DEFAULT_MAX_RADIUS_METERS,
} = {}) {
  const cap = Math.max(1, Math.floor(maxRadiusMeters));
  const raw = Array.isArray(radiusStages) && radiusStages.length > 0
    ? radiusStages
    : [baseRadiusMeters, Math.round(baseRadiusMeters * 1.5), cap];
  const clamped = raw
    .filter(value => Number.isFinite(value) && value > 0)
    .map(value => Math.min(cap, Math.floor(value)));
  const unique = [...new Set([Math.min(cap, Math.max(1, Math.floor(baseRadiusMeters))), ...clamped])];
  unique.sort((a, b) => a - b);
  return unique;
}

export function computeSurgeRatio({ waitingOrders, availableSlots }) {
  const waiting = Math.max(0, Math.floor(waitingOrders));
  const slots = Math.max(0, Math.floor(availableSlots));
  if (slots === 0) {
    return {
      ratio: null,
      zeroSupply: waiting > 0,
    };
  }
  return {
    ratio: waiting / slots,
    zeroSupply: false,
  };
}

export function decideSurgeState({
  waitingOrders,
  availableSlots,
  previousState = null,
  enterRatio = DEFAULT_SURGE_ENTER_RATIO,
  exitRatio = DEFAULT_SURGE_EXIT_RATIO,
  baseRadiusMeters = DEFAULT_BASE_RADIUS_METERS,
  radiusStages = DEFAULT_SURGE_RADIUS_STAGES,
  maxRadiusMeters = DEFAULT_MAX_RADIUS_METERS,
}) {
  const stages = normalizeRadiusStages({ baseRadiusMeters, radiusStages, maxRadiusMeters });
  const maxStage = stages.length - 1;
  const { ratio, zeroSupply } = computeSurgeRatio({ waitingOrders, availableSlots });
  const prevActive = Boolean(previousState?.active);
  const prevStage = Number.isInteger(previousState?.stage)
    ? Math.min(maxStage, Math.max(0, previousState.stage))
    : 0;

  let active = false;
  let stage = 0;
  let reason = 'NORMAL_DEMAND';

  if (zeroSupply) {
    active = true;
    stage = maxStage === 0 ? 0 : (prevActive ? Math.min(maxStage, prevStage + 1) : 1);
    reason = prevActive ? 'ZERO_SUPPLY_ESCALATED' : 'ZERO_SUPPLY_SURGE';
  } else if (ratio !== null && ratio >= enterRatio) {
    active = true;
    stage = maxStage === 0 ? 0 : (prevActive ? Math.min(maxStage, prevStage + 1) : 1);
    reason = prevActive ? 'HIGH_DEMAND_ESCALATED' : 'HIGH_DEMAND_SURGE';
  } else if (prevActive && ratio !== null && ratio >= exitRatio) {
    active = true;
    stage = maxStage === 0 ? 0 : Math.max(1, prevStage);
    reason = 'SURGE_HYSTERESIS_HOLD';
  } else if (prevActive) {
    active = false;
    stage = 0;
    reason = 'SURGE_RECOVERED';
  }

  return {
    active,
    stage,
    radiusMeters: stages[stage],
    ratio,
    zeroSupply,
    waitingOrders: Math.max(0, Math.floor(waitingOrders)),
    availableSlots: Math.max(0, Math.floor(availableSlots)),
    enterRatio,
    exitRatio,
    maxRadiusMeters: stages[maxStage],
    reason,
  };
}

export async function countWaitingReadyOrdersInArea(prisma, bounds) {
  const rows = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS count
    FROM "Order" o
    JOIN "Restaurant" r ON r.id = o."restaurantId"
    WHERE o.status = 'READY'
      AND r.lat >= ${bounds.minLat}
      AND r.lat < ${bounds.maxLat}
      AND r.lng >= ${bounds.minLng}
      AND r.lng < ${bounds.maxLng}
      AND NOT EXISTS (
        SELECT 1 FROM "Assignment" a
        WHERE a."orderId" = o.id AND a."releasedAt" IS NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM "Offer" f
        WHERE f."orderId" = o.id
          AND f.status = 'PENDING'
          AND f."expiresAt" > clock_timestamp()
      )
  `;
  return Number(rows[0]?.count ?? 0);
}

export async function countAvailableSlotsInArea({
  prisma,
  redis,
  city = DEFAULT_CITY,
  lat,
  lng,
  baseRadiusMeters = DEFAULT_BASE_RADIUS_METERS,
  maxAgeMs = RIDER_MAX_AGE_MS,
  scanLimit = DEFAULT_SURGE_SUPPLY_SCAN_LIMIT,
  nowMs,
}) {
  const { online } = await findGeoCandidatesWithFreshness(redis, {
    city,
    lat,
    lng,
    radiusMeters: baseRadiusMeters,
    count: scanLimit,
    maxAgeMs,
    nowMs,
  });

  if (online.length === 0) return 0;

  const riders = await prisma.rider.findMany({
    where: { id: { in: online.map(c => c.riderId) } },
    select: { capacity: true, reserved: true, active: true },
  });

  let slots = 0;
  for (const rider of riders) {
    slots += Math.max(0, rider.capacity - (rider.reserved + rider.active));
  }
  return slots;
}

function parsePreviousState(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      active: Boolean(parsed.active),
      stage: Number.isInteger(parsed.stage) ? parsed.stage : 0,
    };
  } catch {
    return null;
  }
}

export async function evaluateSurgeForPickup({
  prisma,
  redis,
  city = DEFAULT_CITY,
  pickupLat,
  pickupLng,
  baseRadiusMeters = DEFAULT_BASE_RADIUS_METERS,
  cellDegrees = DEFAULT_SURGE_CELL_DEGREES,
  radiusStages = DEFAULT_SURGE_RADIUS_STAGES,
  maxRadiusMeters = DEFAULT_MAX_RADIUS_METERS,
  enterRatio = DEFAULT_SURGE_ENTER_RATIO,
  exitRatio = DEFAULT_SURGE_EXIT_RATIO,
  stateTtlSeconds = DEFAULT_SURGE_STATE_TTL_SECONDS,
  supplyScanLimit = DEFAULT_SURGE_SUPPLY_SCAN_LIMIT,
  maxAgeMs = RIDER_MAX_AGE_MS,
  nowMs,
  enabled = false,
}) {
  if (!enabled) {
    return {
      enabled: false,
      active: false,
      stage: 0,
      radiusMeters: baseRadiusMeters,
      ratio: null,
      zeroSupply: false,
      waitingOrders: 0,
      availableSlots: 0,
      areaKey: null,
      reason: 'SURGE_DISABLED',
    };
  }

  const bounds = areaBoundsForPoint({ lat: pickupLat, lng: pickupLng }, cellDegrees);
  const key = surgeStateKey(city, bounds.areaKey);

  const [rawPrev, waitingOrders, availableSlots] = await Promise.all([
    redis.get(key),
    countWaitingReadyOrdersInArea(prisma, bounds),
    countAvailableSlotsInArea({
      prisma,
      redis,
      city,
      lat: pickupLat,
      lng: pickupLng,
      baseRadiusMeters,
      maxAgeMs,
      scanLimit: supplyScanLimit,
      nowMs,
    }),
  ]);

  const previousState = parsePreviousState(rawPrev);
  const decision = decideSurgeState({
    waitingOrders,
    availableSlots,
    previousState,
    enterRatio,
    exitRatio,
    baseRadiusMeters,
    radiusStages,
    maxRadiusMeters,
  });

  await redis.set(
    key,
    JSON.stringify({
      active: decision.active,
      stage: decision.stage,
      ratio: decision.ratio,
      zero_supply: decision.zeroSupply,
    }),
    'EX',
    stateTtlSeconds,
  );

  log.info('dispatch.surge_evaluated', {
    queue: DISPATCH_QUEUE,
    role: 'worker',
    code: decision.reason,
    radiusMeters: decision.radiusMeters,
    surgeActive: decision.active,
    waitingOrders: decision.waitingOrders,
    availableSlots: decision.availableSlots,
  });

  return {
    enabled: true,
    areaKey: bounds.areaKey,
    ...decision,
  };
}
