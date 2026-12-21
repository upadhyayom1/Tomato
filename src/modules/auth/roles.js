export const ROLES = Object.freeze({
  CUSTOMER: 'CUSTOMER',
  RESTAURANT: 'RESTAURANT',
  RIDER: 'RIDER',
  ADMIN: 'ADMIN',
});

export const ALL_ROLES = Object.freeze(Object.values(ROLES));
export const NON_ADMIN_ROLES = Object.freeze([
  ROLES.CUSTOMER,
  ROLES.RESTAURANT,
  ROLES.RIDER,
]);

const ROLE_SET = new Set(ALL_ROLES);

export function isValidRole(value) {
  return typeof value === 'string' && ROLE_SET.has(value);
}

export function hasRole(actor, allowedRoles) {
  return Boolean(actor && isValidRole(actor.role) && allowedRoles.includes(actor.role));
}
