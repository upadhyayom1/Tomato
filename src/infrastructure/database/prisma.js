import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import { classifyErrorCode, log } from '../../logger.js';
import { withTimeout } from '../timeouts.js';

export function createDatabase({
  connectionString,
  poolMax = 5,
  connectionTimeoutMillis = 3000,
  idleTimeoutMillis = 30000,
  pingTimeoutMillis = 2000,
}) {
  const pool = new pg.Pool({
    connectionString,
    max: poolMax,
    connectionTimeoutMillis,
    idleTimeoutMillis,
  });

  let closed = false;

  pool.on('error', err => {
    if (closed) return;
    log.error('database.pool_error', {
      dependency: 'database',
      code: classifyErrorCode(err, 'DATABASE_POOL_ERROR'),
    });
  });

  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  return {
    prisma,
    pool,
    async ping() {
      await withTimeout(prisma.$queryRaw`SELECT 1`, pingTimeoutMillis, 'TIMEOUT');
      return true;
    },
    async close() {
      if (closed) return;
      closed = true;
      await prisma.$disconnect();
      await pool.end();
    },
  };
}
