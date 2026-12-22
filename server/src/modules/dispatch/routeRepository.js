export async function loadActiveOrdersForRider(tx, riderId, { excludeOrderId } = {}) {
  const rows = await tx.assignment.findMany({
    where: {
      riderId,
      releasedAt: null,
      ...(excludeOrderId ? { orderId: { not: excludeOrderId } } : {}),
    },
    select: {
      orderId: true,
      offer: {
        select: {
          order: {
            select: {
              id: true,
              status: true,
              dropLat: true,
              dropLng: true,
              restaurant: { select: { lat: true, lng: true } },
            },
          },
        },
      },
    },
  });

  return rows.map(row => {
    const order = row.offer.order;
    return {
      id: order.id,
      status: order.status,
      pickedUp: order.status === 'PICKED_UP',
      pickup: { lat: order.restaurant.lat, lng: order.restaurant.lng },
      dropoff: { lat: order.dropLat, lng: order.dropLng },
    };
  });
}

export async function replaceRiderPendingRouteStops(tx, { riderId, stops }) {
  const routeRows = await tx.$queryRaw`
    INSERT INTO "Route" (id, "riderId", version, "updatedAt")
    VALUES (gen_random_uuid(), ${riderId}::uuid, 1, clock_timestamp())
    ON CONFLICT ("riderId")
    DO UPDATE SET version = "Route".version + 1, "updatedAt" = clock_timestamp()
    RETURNING id, version
  `;
  const route = routeRows[0];

  // Clear incomplete stops so re-sequencing never collides on (routeId, sequence).
  await tx.routeStop.deleteMany({
    where: {
      routeId: route.id,
      completedAt: null,
    },
  });

  const maxCompletedRows = await tx.$queryRaw`
    SELECT COALESCE(MAX(sequence), 0)::int AS "maxSeq"
    FROM "RouteStop"
    WHERE "routeId" = ${route.id}::uuid
  `;
  const startSeq = (maxCompletedRows[0]?.maxSeq ?? 0) + 1;

  if (stops.length > 0) {
    await tx.routeStop.createMany({
      data: stops.map((stop, idx) => ({
        routeId: route.id,
        orderId: stop.orderId,
        type: stop.type,
        sequence: startSeq + idx,
      })),
    });
  }

  return { routeId: route.id, version: route.version };
}

export async function markOrderStopCompleted(tx, { orderId, type }) {
  await tx.$queryRaw`
    UPDATE "RouteStop"
    SET "completedAt" = clock_timestamp()
    WHERE "orderId" = ${orderId}::uuid
      AND type = ${type}::"RouteStopType"
      AND "completedAt" IS NULL
  `;
}

export async function removeCancelledOrderFromRiderRoute(tx, { riderId, orderId }) {
  const route = await tx.route.findUnique({
    where: { riderId },
    select: { id: true },
  });
  if (!route) return;

  await tx.routeStop.deleteMany({
    where: {
      routeId: route.id,
      orderId,
      completedAt: null,
    },
  });

  // Compact remaining incomplete stops in deterministic sequence order and bump version.
  const remaining = await tx.routeStop.findMany({
    where: { routeId: route.id, completedAt: null },
    orderBy: { sequence: 'asc' },
    select: { id: true, orderId: true, type: true },
  });

  await replaceRiderPendingRouteStops(tx, {
    riderId,
    stops: remaining.map(({ orderId: oid, type }) => ({ orderId: oid, type })),
  });
}

export async function loadPendingRouteStopsForOrder(prisma, orderId) {
  const assignment = await prisma.assignment.findFirst({
    where: { orderId, releasedAt: null },
    select: { riderId: true },
  });
  if (!assignment) return null;

  const route = await prisma.route.findUnique({
    where: { riderId: assignment.riderId },
    select: {
      id: true,
      riderId: true,
      version: true,
      stops: {
        where: { completedAt: null },
        orderBy: { sequence: 'asc' },
        select: {
          orderId: true,
          type: true,
          sequence: true,
          order: {
            select: {
              dropLat: true,
              dropLng: true,
              restaurant: { select: { lat: true, lng: true } },
            },
          },
        },
      },
    },
  });
  if (!route) return null;

  return {
    riderId: route.riderId,
    version: route.version,
    stops: route.stops.map(s => ({
      orderId: s.orderId,
      type: s.type,
      sequence: s.sequence,
      lat: s.type === 'PICKUP' ? s.order.restaurant.lat : s.order.dropLat,
      lng: s.type === 'PICKUP' ? s.order.restaurant.lng : s.order.dropLng,
    })),
  };
}
