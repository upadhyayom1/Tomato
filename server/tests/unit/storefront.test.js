import { describe, expect, it } from 'vitest';
import { listActiveOffersForRider } from '../../src/modules/dispatch/offers.js';
import { createEvalActors } from '../../src/modules/evaluation/service.js';

describe('React evaluation options', () => {
  it('returns expiry only to clients requesting it', async () => {
    const ids = { offer_id: 'offer', order_id: 'order' };
    const expiresAt = new Date();
    const prisma = { $queryRaw: async () => [{ ...ids, expiresAt }] };
    expect((await listActiveOffersForRider(prisma, 'r')).offers).toEqual([ids]);
    expect((await listActiveOffersForRider(prisma, 'r', true)).offers).toEqual([
      { ...ids, expires_at: expiresAt.toISOString() },
    ]);
  });
  it.each([
    [false, 2],
    [true, 6],
  ])('storefront=%s seeds %d items', async (storefront, size) => {
    let menu = [];
    const prisma = {
      $transaction: (fn) =>
        fn({
          user: { createMany: async () => {} },
          restaurant: { createMany: async () => {} },
          menuItem: {
            createMany: async ({ data }) => {
              menu = data;
            },
          },
        }),
    };
    const input = { riders: 0, customers: 0, restaurants: 1, near: { lat: 12, lng: 77 } };
    await createEvalActors({
      prisma,
      input,
      storefront,
      tokenService: { issueToken: async () => 'test' },
    });
    expect(menu).toHaveLength(size);
  });
});
