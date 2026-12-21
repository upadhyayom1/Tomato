import { z } from 'zod';
import { AppError } from '../../errors/appError.js';
import { REDIS_GEO_MAX_LAT } from './keys.js';

const locationSchema = z.strictObject({
  lat: z.number().finite().min(-REDIS_GEO_MAX_LAT).max(REDIS_GEO_MAX_LAT),
  lng: z.number().finite().min(-180).max(180),
});

export function validateRiderLocationInput(body) {
  const parsed = locationSchema.safeParse(body);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map(issue => issue.path.join('.') || 'body'))];
    throw AppError.badRequest(
      'INVALID_INPUT',
      'Invalid location payload: ' + fields.join(', '),
    );
  }
  return parsed.data;
}
