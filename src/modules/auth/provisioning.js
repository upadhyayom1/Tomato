import { ROLES } from './roles.js';

export async function provisionAdmin({ prisma, tokenService, ttlSeconds }) {
  // Admins intentionally have no Customer, Restaurant, or Rider profile row.
  const user = await prisma.$transaction(tx => tx.user.create({
    data: { role: ROLES.ADMIN },
    select: { id: true, role: true },
  }));

  const expiresInSeconds = ttlSeconds ?? tokenService.ttlSeconds;
  const token = await tokenService.issueToken({
    userId: user.id,
    role: user.role,
    ttlSeconds: expiresInSeconds,
  });

  return {
    id: user.id,
    role: user.role,
    token,
    expiresInSeconds,
  };
}
