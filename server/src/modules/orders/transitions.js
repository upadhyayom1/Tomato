import { AppError } from '../../errors/appError.js';
import { assertCanAccessOrder } from '../auth/authorization.js';
import { ROLES } from '../auth/roles.js';

export const TRANSITION_TABLE = Object.freeze({
  PLACED: Object.freeze({
    ACCEPTED: Object.freeze({ roles: Object.freeze([ROLES.RESTAURANT]), requiresPaid: true }),
    CANCELLED: Object.freeze({
      roles: Object.freeze([ROLES.CUSTOMER, ROLES.RESTAURANT, ROLES.ADMIN]),
      requiresPaid: false,
    }),
  }),
  ACCEPTED: Object.freeze({
    READY: Object.freeze({ roles: Object.freeze([ROLES.RESTAURANT]), requiresPaid: false }),
    CANCELLED: Object.freeze({
      roles: Object.freeze([ROLES.RESTAURANT, ROLES.ADMIN]),
      requiresPaid: false,
    }),
  }),
  READY: Object.freeze({
    PICKED_UP: Object.freeze({ roles: Object.freeze([ROLES.RIDER]), requiresPaid: false }),
    CANCELLED: Object.freeze({ roles: Object.freeze([ROLES.ADMIN]), requiresPaid: false }),
  }),
  PICKED_UP: Object.freeze({
    DELIVERED: Object.freeze({ roles: Object.freeze([ROLES.RIDER]), requiresPaid: false }),
  }),
  DELIVERED: Object.freeze({}),
  CANCELLED: Object.freeze({}),
});

export function resolveTransition({ actor, order, targetStatus }) {
  // Check ownership/assignment first so unauthorized callers cannot mutate or probe transitions.
  assertCanAccessOrder(actor, order);

  const allowedTargets = TRANSITION_TABLE[order.status];
  const rule = allowedTargets?.[targetStatus];
  if (!rule) {
    throw AppError.conflict(
      'INVALID_STATE_TRANSITION',
      `Cannot transition order from ${order.status} to ${targetStatus}`,
    );
  }

  if (!rule.roles.includes(actor.role)) {
    throw AppError.forbidden(
      'FORBIDDEN',
      'You do not have permission to perform this status transition',
    );
  }

  return rule;
}
