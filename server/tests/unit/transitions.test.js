import { expect, test } from 'vitest';
import { ROLES } from '../../src/modules/auth/roles.js';
import { resolveTransition } from '../../src/modules/orders/transitions.js';

const baseOrder = {
  customerId: 'cust-1',
  restaurantId: 'rest-1',
  assignedRiderId: 'rider-1',
};

const actors = {
  CUSTOMER: { id: 'cust-1', role: ROLES.CUSTOMER },
  RESTAURANT: { id: 'rest-1', role: ROLES.RESTAURANT },
  RIDER: { id: 'rider-1', role: ROLES.RIDER },
  ADMIN: { id: 'admin-1', role: ROLES.ADMIN },
};

const legalEdges = new Map([
  ['PLACED->ACCEPTED', { roles: [ROLES.RESTAURANT], requiresPaid: true }],
  ['ACCEPTED->READY', { roles: [ROLES.RESTAURANT], requiresPaid: false }],
  ['READY->PICKED_UP', { roles: [ROLES.RIDER], requiresPaid: false }],
  ['PICKED_UP->DELIVERED', { roles: [ROLES.RIDER], requiresPaid: false }],
  ['PLACED->CANCELLED', { roles: [ROLES.CUSTOMER, ROLES.RESTAURANT, ROLES.ADMIN], requiresPaid: false }],
  ['ACCEPTED->CANCELLED', { roles: [ROLES.RESTAURANT, ROLES.ADMIN], requiresPaid: false }],
  ['READY->CANCELLED', { roles: [ROLES.ADMIN], requiresPaid: false }],
]);

const statuses = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];
const targets = ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];

test('enforces the full (status, target, role) transition matrix exhaustively', () => {
  for (const currentStatus of statuses) {
    for (const targetStatus of targets) {
      const edge = legalEdges.get(`${currentStatus}->${targetStatus}`);
      for (const role of Object.values(ROLES)) {
        const order = { ...baseOrder, status: currentStatus };
        const actor = actors[role];

        if (!edge) {
          expect(() => resolveTransition({ actor, order, targetStatus })).toThrow(/Cannot transition/);
        } else if (!edge.roles.includes(role)) {
          expect(() => resolveTransition({ actor, order, targetStatus })).toThrow(/permission/);
        } else {
          const rule = resolveTransition({ actor, order, targetStatus });
          expect(rule.requiresPaid).toBe(edge.requiresPaid);
        }
      }
    }
  }
});

test('rejects non-owning actors and unassigned riders before checking transitions', () => {
  expect(() => resolveTransition({
    actor: { id: 'other-rest', role: ROLES.RESTAURANT },
    order: { ...baseOrder, status: 'ACCEPTED' },
    targetStatus: 'READY',
  })).toThrow(/permission/);

  expect(() => resolveTransition({
    actor: { id: 'rider-1', role: ROLES.RIDER },
    order: { ...baseOrder, status: 'READY', assignedRiderId: null },
    targetStatus: 'PICKED_UP',
  })).toThrow(/permission/);
});
