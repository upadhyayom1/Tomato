import { AppError } from '../../errors/appError.js';
import { hasRole, isValidRole } from './roles.js';

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

export function parseBearerToken(req) {
  const header = req.get?.('authorization') ?? req.headers?.authorization;
  if (typeof header !== 'string' || header.trim().length === 0) {
    throw AppError.unauthorized('AUTH_REQUIRED', 'Authentication required');
  }
  const match = header.trim().match(BEARER_PATTERN);
  if (!match) {
    throw AppError.unauthorized('AUTH_TOKEN_INVALID', 'Invalid authentication token');
  }
  return match[1];
}

export function createAuthenticate(tokenService) {
  if (!tokenService || typeof tokenService.verifyToken !== 'function') {
    throw new Error('Authentication middleware requires a tokenService');
  }

  return async function authenticate(req, res, next) {
    const token = parseBearerToken(req);
    req.actor = await tokenService.verifyToken(token);
    next();
  };
}

export function requireRole(...allowedRoles) {
  if (allowedRoles.length === 0 || !allowedRoles.every(isValidRole)) {
    throw new Error('requireRole expects one or more valid roles');
  }

  return function authorizeRole(req, res, next) {
    if (!req.actor) {
      throw AppError.unauthorized('AUTH_REQUIRED', 'Authentication required');
    }
    if (!hasRole(req.actor, allowedRoles)) {
      throw AppError.forbidden('FORBIDDEN', 'You do not have permission to perform this action');
    }
    next();
  };
}

export function requireSelfParam(paramName = 'id', allowedRoles = []) {
  if (allowedRoles.length > 0 && !allowedRoles.every(isValidRole)) {
    throw new Error('requireSelfParam expects valid roles');
  }

  return function authorizeSelf(req, res, next) {
    if (!req.actor) {
      throw AppError.unauthorized('AUTH_REQUIRED', 'Authentication required');
    }
    if (allowedRoles.length > 0 && !hasRole(req.actor, allowedRoles)) {
      throw AppError.forbidden('FORBIDDEN', 'You do not have permission to perform this action');
    }
    if (req.params?.[paramName] !== req.actor.id) {
      throw AppError.forbidden('FORBIDDEN', 'You do not have permission to access this resource');
    }
    next();
  };
}
