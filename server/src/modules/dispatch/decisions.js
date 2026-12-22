const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function optionalUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : null;
}

export async function recordDispatchDecision(
  prisma,
  {
    orderId,
    outboxEventId = null,
    round = 1,
    retryAttempt = 0,
    radiusMeters,
    stats = null,
    surge = null,
    batchRejectedCount = 0,
    selectedRiderId = null,
    selectedDistanceMeters = null,
    batchDetourSeconds = null,
    outcome,
    reason = null,
  },
) {
  const effectiveRadius = Math.max(
    1,
    Math.floor(stats?.radiusMeters ?? surge?.radiusMeters ?? radiusMeters ?? 5000),
  );

  return prisma.dispatchDecision.create({
    data: {
      orderId,
      outboxEventId: optionalUuid(outboxEventId),
      round: Math.max(1, Math.floor(round)),
      retryAttempt: Math.max(0, Math.floor(retryAttempt)),
      radiusMeters: effectiveRadius,
      nearbyCount: Math.max(0, Math.floor(stats?.rawCount ?? 0)),
      staleCount: Math.max(0, Math.floor(stats?.staleCount ?? 0)),
      fullCount: Math.max(0, Math.floor(stats?.fullCount ?? 0)),
      excludedCount: Math.max(0, Math.floor(stats?.excludedCount ?? 0)),
      batchRejectedCount: Math.max(0, Math.floor(batchRejectedCount)),
      selectedRiderId: optionalUuid(selectedRiderId),
      selectedDistanceMeters: typeof selectedDistanceMeters === 'number' && Number.isFinite(selectedDistanceMeters)
        ? Math.max(0, selectedDistanceMeters)
        : null,
      surgeActive: Boolean(surge?.active),
      surgeRatio: typeof surge?.ratio === 'number' && Number.isFinite(surge.ratio)
        ? surge.ratio
        : null,
      surgeZeroSupply: Boolean(surge?.zeroSupply),
      batchDetourSeconds: typeof batchDetourSeconds === 'number' && Number.isFinite(batchDetourSeconds)
        ? Math.max(0, Math.floor(batchDetourSeconds))
        : null,
      outcome,
      reason,
    },
  });
}

export function formatAdminDispatchDecision(row) {
  return {
    id: row.id,
    outbox_event_id: row.outboxEventId,
    round: row.round,
    retry_attempt: row.retryAttempt,
    radius_meters: row.radiusMeters,
    nearby_count: row.nearbyCount,
    stale_count: row.staleCount,
    full_count: row.fullCount,
    excluded_count: row.excludedCount,
    batch_rejected_count: row.batchRejectedCount,
    selected_rider_id: row.selectedRiderId,
    selected_distance_meters: row.selectedDistanceMeters,
    surge_active: row.surgeActive,
    surge_ratio: row.surgeRatio,
    surge_zero_supply: row.surgeZeroSupply,
    batch_detour_seconds: row.batchDetourSeconds,
    outcome: row.outcome,
    reason: row.reason,
    created_at: row.createdAt.toISOString(),
  };
}

export async function listDispatchDecisionsForOrder(prisma, orderId) {
  const rows = await prisma.dispatchDecision.findMany({
    where: { orderId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(formatAdminDispatchDecision);
}

// Customer-safe aggregate summary: never expose candidate or selected rider IDs or coordinates.
export function summarizeDispatchDecisions(decisions = []) {
  let noEligibleCount = 0;
  let surgeActiveCount = 0;
  let batchRejectedCount = 0;
  let maxRadiusMeters = 0;
  let offerCreatedCount = 0;

  for (const d of decisions) {
    if (d.reason === 'NO_ELIGIBLE_RIDERS') noEligibleCount += 1;
    if (d.surgeActive) surgeActiveCount += 1;
    batchRejectedCount += d.batchRejectedCount ?? 0;
    if (typeof d.radiusMeters === 'number' && d.radiusMeters > maxRadiusMeters) {
      maxRadiusMeters = d.radiusMeters;
    }
    if (d.outcome === 'offer_created') offerCreatedCount += 1;
  }

  return {
    attempts: decisions.length,
    offer_created_count: offerCreatedCount,
    no_eligible_count: noEligibleCount,
    surge_active_count: surgeActiveCount,
    batch_rejected_count: batchRejectedCount,
    max_radius_meters: maxRadiusMeters > 0 ? maxRadiusMeters : null,
  };
}
