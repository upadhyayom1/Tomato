export async function loadActiveOrdersForRider(tx, riderId, { excludeOrderId } = {}) {
  // One join instead of loading the assignment, offer, order and kitchen separately.
  const rows = await tx.sql`
    SELECT o.id, o.status, o."dropLat", o."dropLng", r.lat, r.lng
    FROM "Assignment" a
    JOIN "Order" o ON o.id = a."orderId"
    JOIN "Restaurant" r ON r.id = o."restaurantId"
    WHERE a."riderId" = ${riderId}::uuid AND a."releasedAt" IS NULL
      AND o.id IS DISTINCT FROM ${excludeOrderId ?? null}::uuid
  `;
  return rows.map(order => ({
    id: order.id,
    status: order.status,
    pickedUp: order.status === 'PICKED_UP',
    pickup: { lat: order.lat, lng: order.lng },
    dropoff: { lat: order.dropLat, lng: order.dropLng },
  }));
}

export async function replaceRiderPendingRouteStops(tx, { riderId, stops }) {
  const routeRows = await tx.sql`
    INSERT INTO "Route" (id, "riderId", version, "updatedAt")
    VALUES (gen_random_uuid(), ${riderId}::uuid, 1, clock_timestamp())
    ON CONFLICT ("riderId")
    DO UPDATE SET version = "Route".version + 1, "updatedAt" = clock_timestamp()
    RETURNING id, version
  `;
  const route = routeRows[0];

  // Clear incomplete stops so re-sequencing never collides on (routeId, sequence).
  await tx.sql`DELETE FROM "RouteStop" WHERE "routeId" = ${route.id}::uuid AND "completedAt" IS NULL`;
  if (stops.length) {
    await tx.sql`
      INSERT INTO "RouteStop" (id, "routeId", "orderId", type, sequence)
      SELECT gen_random_uuid(), ${route.id}::uuid, (item->>'orderId')::uuid,
             (item->>'type')::"RouteStopType", prior.max_seq + stop.idx::int
      FROM jsonb_array_elements(${JSON.stringify(stops)}::jsonb) WITH ORDINALITY AS stop(item, idx)
      CROSS JOIN (
        SELECT COALESCE(MAX(sequence), 0) AS max_seq FROM "RouteStop"
        WHERE "routeId" = ${route.id}::uuid
      ) prior
    `;
  }

  return { routeId: route.id, version: route.version };
}

export async function markOrderStopCompleted(tx, { orderId, type }) {
  await tx.sql`
    UPDATE "RouteStop"
    SET "completedAt" = clock_timestamp()
    WHERE "orderId" = ${orderId}::uuid
      AND type = ${type}::"RouteStopType"
      AND "completedAt" IS NULL
  `;
}

export async function removeCancelledOrderFromRiderRoute(tx, { riderId, orderId }) {
  const [route] = await tx.sql`SELECT id FROM "Route" WHERE "riderId" = ${riderId}::uuid`;
  if (!route) return;
  // The replacement below deletes incomplete stops and compacts the survivors.
  const remaining = await tx.sql`
    SELECT "orderId", type FROM "RouteStop"
    WHERE "routeId" = ${route.id}::uuid AND "completedAt" IS NULL AND "orderId" <> ${orderId}::uuid
    ORDER BY sequence
  `;
  await replaceRiderPendingRouteStops(tx, {
    riderId,
    stops: remaining,
  });
}

export async function loadPendingRouteStopsForOrder(prisma, orderId) {
  // Read the active assignment and the ordered stops in one snapshot.
  // Sibling orders inform the ETA only and are never returned on the stream.
  const rows = await prisma.sql`
    SELECT a."riderId", r.version, s."orderId", s.type, s.sequence,
           CASE WHEN s.type = 'PICKUP' THEN k.lat ELSE o."dropLat" END AS lat,
           CASE WHEN s.type = 'PICKUP' THEN k.lng ELSE o."dropLng" END AS lng
    FROM "Assignment" a
    JOIN "Route" r ON r."riderId" = a."riderId"
    JOIN "RouteStop" s ON s."routeId" = r.id AND s."completedAt" IS NULL
    JOIN "Order" o ON o.id = s."orderId"
    JOIN "Restaurant" k ON k.id = o."restaurantId"
    WHERE a."orderId" = ${orderId}::uuid AND a."releasedAt" IS NULL
    ORDER BY s.sequence
  `;
  if (!rows.length) return null;
  return {
    riderId: rows[0].riderId,
    version: rows[0].version,
    stops: rows.map(({ orderId, type, sequence, lat, lng }) => ({ orderId, type, sequence, lat, lng })),
  };
}
