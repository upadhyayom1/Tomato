import { AppError } from '../../errors/appError.js';
import { ROLES, isValidRole } from './roles.js';

function requireActor(actor) {
  if (!actor || !isValidRole(actor.role) || typeof actor.id !== 'string' || actor.id.length === 0) {
    throw AppError.unauthorized('AUTH_REQUIRED', 'Authentication required');
  }
}

function forbiddenError() {
  return AppError.forbidden('FORBIDDEN', 'You do not have permission to access this resource');
}

// Prisma `where` scope for reading an order according to the verified actor identity.
export function orderAccessWhere(actor, orderId) {
  requireActor(actor);
  const idFilter = orderId ? { id: orderId } : {};

  switch (actor.role) {
    case ROLES.ADMIN:
      return idFilter;
    case ROLES.CUSTOMER:
      return { ...idFilter, customerId: actor.id };
    case ROLES.RESTAURANT:
      return { ...idFilter, restaurantId: actor.id };
    case ROLES.RIDER:
      return {
        ...idFilter,
        offers: {
          some: {
            riderId: actor.id,
            assignment: { is: { releasedAt: null } },
          },
        },
      };
    default:
      throw forbiddenError();
  }
}

// Strict owning-customer scope for tracking streams and grounded AI support.
export function orderOwnerWhere(actor, orderId) {
  requireActor(actor);
  if (actor.role !== ROLES.CUSTOMER) {
    throw forbiddenError();
  }
  return orderId ? { id: orderId, customerId: actor.id } : { customerId: actor.id };
}

export function assertCanAccessOrder(actor, order) {
  requireActor(actor);
  if (!order) {
    throw forbiddenError();
  }

  switch (actor.role) {
    case ROLES.ADMIN:
      return;
    case ROLES.CUSTOMER:
      if (order.customerId === actor.id) return;
      throw forbiddenError();
    case ROLES.RESTAURANT:
      if (order.restaurantId === actor.id) return;
      throw forbiddenError();
    case ROLES.RIDER:
      if (order.assignedRiderId && order.assignedRiderId === actor.id) return;
      throw forbiddenError();
    default:
      throw forbiddenError();
  }
}

export function assertCanAccessRider(actor, riderId) {
  requireActor(actor);
  if (actor.role !== ROLES.RIDER || actor.id !== riderId) {
    throw forbiddenError();
  }
}

export function assertCanAccessRestaurant(actor, restaurantId) {
  requireActor(actor);
  if (actor.role !== ROLES.RESTAURANT || actor.id !== restaurantId) {
    throw forbiddenError();
  }
}
