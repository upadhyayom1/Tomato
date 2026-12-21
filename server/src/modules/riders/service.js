import { AppError } from '../../errors/appError.js';
import { DEFAULT_CITY, RIDER_MAX_AGE_MS } from './keys.js';
import { updateRiderLocation } from './locationIndex.js';

export async function recordRiderLocation({ redis, riderId, lat, lng, city = DEFAULT_CITY }) {
  try {
    const updated = await updateRiderLocation(redis, {
      city,
      riderId,
      lat,
      lng,
    });
    return {
      rider_id: updated.riderId,
      status: 'online',
      observed_at: new Date(updated.observedAtMs).toISOString(),
      online_window_seconds: Math.floor(RIDER_MAX_AGE_MS / 1000),
    };
  } catch {
    throw new AppError(
      503,
      'REDIS_UNAVAILABLE',
      'Location service is temporarily unavailable',
    );
  }
}
