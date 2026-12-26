import {
  DEFAULT_CITY,
  RIDER_MAX_AGE_MS,
  riderGeoKey,
  riderSeenKey,
  riderUpdatesChannel,
} from './keys.js';

// Atomically updates GEO (lng, lat order), last-seen timestamp (ms), and publishes the update.
const UPDATE_LOCATION_LUA = `
local observedAtMs = tonumber(ARGV[4])
if not observedAtMs then
  local t = redis.call('TIME')
  observedAtMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end
redis.call('GEOADD', KEYS[1], ARGV[1], ARGV[2], ARGV[3])
redis.call('ZADD', KEYS[2], observedAtMs, ARGV[3])
local payload = cjson.encode({
  rider_id = ARGV[3],
  lat = tonumber(ARGV[2]),
  lng = tonumber(ARGV[1]),
  observed_at_ms = observedAtMs,
})
redis.call('PUBLISH', KEYS[3], payload)
return observedAtMs
`;

// Rechecks each candidate's last-seen score atomically before removing from both sorted sets.
const CLEANUP_STALE_RIDERS_LUA = `
local cutoff = tonumber(ARGV[1])
if not cutoff then
  local t = redis.call('TIME')
  cutoff = (tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)) - tonumber(ARGV[3])
end
local limit = tonumber(ARGV[2])
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', cutoff, 'LIMIT', 0, limit)
local removed = 0
for _, riderId in ipairs(stale) do
  local score = tonumber(redis.call('ZSCORE', KEYS[2], riderId))
  if score and score <= cutoff then
    redis.call('ZREM', KEYS[2], riderId)
    redis.call('ZREM', KEYS[1], riderId)
    removed = removed + 1
  end
end
return removed
`;

async function getServerTimeMs(redis) {
  const [seconds, microseconds] = await redis.time();
  return Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000);
}

export async function updateRiderLocation(
  redis,
  { city = DEFAULT_CITY, riderId, lat, lng, observedAtMs },
) {
  const result = await redis.eval(
    UPDATE_LOCATION_LUA,
    3,
    riderGeoKey(city),
    riderSeenKey(city),
    riderUpdatesChannel(city),
    String(lng), // Redis GEOADD expects longitude first, then latitude.
    String(lat),
    riderId,
    observedAtMs !== undefined ? String(Math.floor(observedAtMs)) : '',
  );

  return {
    riderId,
    observedAtMs: Number(result),
  };
}

export async function cleanupStaleRiders(
  redis,
  { city = DEFAULT_CITY, maxAgeMs = RIDER_MAX_AGE_MS, batchSize = 500, nowMs } = {},
) {
  const cutoffArg = nowMs !== undefined ? String(Math.floor(nowMs) - maxAgeMs) : '';
  const removed = await redis.eval(
    CLEANUP_STALE_RIDERS_LUA,
    2,
    riderGeoKey(city),
    riderSeenKey(city),
    cutoffArg,
    String(batchSize),
    String(maxAgeMs),
  );
  return Number(removed);
}

// Return positions and freshness in the same Redis snapshot. One ZMSCORE
// covers the entire bounded page, including when the nearest rider is stale.
const NEARBY_LUA = `
local hits = redis.call('GEOSEARCH', KEYS[1], 'FROMLONLAT', ARGV[1], ARGV[2],
  'BYRADIUS', ARGV[3], 'm', 'ASC', 'COUNT', ARGV[4], 'WITHDIST', 'WITHCOORD')
if #hits == 0 then return { {}, {}, 0 } end
local ids = {}
for i, hit in ipairs(hits) do ids[i] = hit[1] end
local seen = redis.call('ZMSCORE', KEYS[2], unpack(ids))
local t = redis.call('TIME')
return { hits, seen, tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000) }
`;

export async function findGeoCandidatesWithFreshness(
  redis,
  {
    city = DEFAULT_CITY,
    lat,
    lng,
    radiusMeters,
    count = 50,
    maxAgeMs = RIDER_MAX_AGE_MS,
    nowMs,
  },
) {
  const [geoResults, scores, serverTime] = await redis.eval(
    NEARBY_LUA, 2, riderGeoKey(city), riderSeenKey(city),
    String(lng), String(lat), String(radiusMeters), String(count),
  );
  const referenceNowMs = nowMs ?? Number(serverTime);
  const online = [];
  let staleCount = 0;

  for (let i = 0; i < geoResults.length; i += 1) {
    const [riderId, rawDistance, position] = geoResults[i];
    const rawScore = scores[i];
    if (rawScore === null || rawScore === undefined) {
      staleCount += 1;
      continue;
    }

    const observedAtMs = Number(rawScore);
    // Online means age strictly below maxAgeMs (60 seconds).
    if (referenceNowMs - observedAtMs >= maxAgeMs) {
      staleCount += 1;
      continue;
    }

    online.push({
      riderId,
      distanceMeters: Number(rawDistance),
      lng: Number(position[0]),
      lat: Number(position[1]),
      observedAtMs,
      ageMs: Math.max(0, referenceNowMs - observedAtMs),
    });
  }

  online.sort((a, b) => {
    if (a.distanceMeters !== b.distanceMeters) {
      return a.distanceMeters - b.distanceMeters;
    }
    return a.riderId.localeCompare(b.riderId);
  });

  return {
    rawCount: geoResults.length,
    staleCount,
    online,
  };
}

export async function findNearbyOnlineRiders(redis, options) {
  const { online } = await findGeoCandidatesWithFreshness(redis, options);
  return online;
}

export async function getRiderLocation(
  redis,
  { city = DEFAULT_CITY, riderId, maxAgeMs = RIDER_MAX_AGE_MS, nowMs },
) {
  const [positions, rawScore, referenceNowMs] = await Promise.all([
    redis.geopos(riderGeoKey(city), riderId),
    redis.zscore(riderSeenKey(city), riderId),
    nowMs !== undefined ? Promise.resolve(nowMs) : getServerTimeMs(redis),
  ]);

  const pos = positions?.[0];
  if (!pos || rawScore === null || rawScore === undefined) {
    return null;
  }

  const observedAtMs = Number(rawScore);
  const rawAgeMs = referenceNowMs - observedAtMs;
  return {
    riderId,
    lng: Number(pos[0]),
    lat: Number(pos[1]),
    observedAtMs,
    ageMs: Math.max(0, rawAgeMs),
    fresh: rawAgeMs < maxAgeMs,
  };
}
