import { SignJWT, errors, jwtVerify } from 'jose';
import { z } from 'zod';
import {
  DEFAULT_JWT_AUDIENCE,
  DEFAULT_JWT_ISSUER,
  DEFAULT_JWT_TTL_SECONDS,
  MIN_JWT_SECRET_LENGTH,
} from '../../config/env.js';
import { AppError } from '../../errors/appError.js';
import { isValidRole } from './roles.js';

export const JWT_ALGORITHM = 'HS256';
const REQUIRED_CLAIMS = ['sub', 'role', 'exp', 'iat', 'iss', 'aud'];
const uuidSchema = z.uuid();

function invalidTokenError() {
  return AppError.unauthorized('AUTH_TOKEN_INVALID', 'Invalid authentication token');
}

export function createTokenService({
  secret,
  issuer = DEFAULT_JWT_ISSUER,
  audience = DEFAULT_JWT_AUDIENCE,
  ttlSeconds = DEFAULT_JWT_TTL_SECONDS,
}) {
  if (typeof secret !== 'string' || secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error('JWT_SECRET must be at least 32 characters');
  }
  if (typeof issuer !== 'string' || issuer.length === 0) {
    throw new Error('JWT_ISSUER must be a non-empty string');
  }
  if (typeof audience !== 'string' || audience.length === 0) {
    throw new Error('JWT_AUDIENCE must be a non-empty string');
  }
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 86400) {
    throw new Error('JWT_TTL_SECONDS must be an integer between 1 and 86400');
  }

  // Import once per service, while still verifying every token and expiry.
  const key = crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' },
    false, ['sign', 'verify'],
  );

  return {
    issuer,
    audience,
    ttlSeconds,

    async issueToken({ userId, role, ttlSeconds: overrideTtl }) {
      const parsedId = uuidSchema.safeParse(userId);
      if (!parsedId.success) {
        throw new Error('Invalid userId for token issuance');
      }
      if (!isValidRole(role)) {
        throw new Error('Invalid role for token issuance');
      }
      const effectiveTtl = overrideTtl ?? ttlSeconds;
      if (!Number.isInteger(effectiveTtl) || effectiveTtl < 1 || effectiveTtl > 86400) {
        throw new Error('Invalid ttlSeconds for token issuance');
      }

      const issuedAt = Math.floor(Date.now() / 1000);
      return new SignJWT({ role })
        .setProtectedHeader({ alg: JWT_ALGORITHM, typ: 'JWT' })
        .setSubject(parsedId.data)
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + effectiveTtl)
        .sign(await key);
    },

    async verifyToken(token, { currentDate } = {}) {
      if (typeof token !== 'string' || token.length === 0) {
        throw invalidTokenError();
      }

      let verified;
      try {
        verified = await jwtVerify(token, await key, {
          algorithms: [JWT_ALGORITHM],
          issuer,
          audience,
          requiredClaims: REQUIRED_CLAIMS,
          clockTolerance: 0,
          currentDate,
        });
      } catch (err) {
        if (err instanceof errors.JWTExpired) {
          throw AppError.unauthorized('AUTH_TOKEN_EXPIRED', 'Authentication token has expired');
        }
        throw invalidTokenError();
      }

      const { payload, protectedHeader } = verified;
      if (protectedHeader.alg !== JWT_ALGORITHM) {
        throw invalidTokenError();
      }

      const parsedSub = uuidSchema.safeParse(payload.sub);
      if (!parsedSub.success || !isValidRole(payload.role)) {
        throw invalidTokenError();
      }

      return Object.freeze({ id: parsedSub.data, role: payload.role });
    },
  };
}
