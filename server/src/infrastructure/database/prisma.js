import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import { classifyErrorCode, log } from '../../logger.js';
import { withTimeout } from '../timeouts.js';

function shouldSetUtcStartupOption(connectionString) {
  try {
    // Neon's PgBouncer pooler already uses UTC and can reject arbitrary startup `options`.
    return !new URL(connectionString).hostname.includes('-pooler.');
  } catch {
    return false;
  }
}

export function createDatabase({
  connectionString,
  poolMax = 5,
  role,
  connectionTimeoutMillis = 10000,
  idleTimeoutMillis = 30000,
  pingTimeoutMillis = 8000,
}) {
  const poolConfig = {
    connectionString,
    max: poolMax,
    connectionTimeoutMillis,
    idleTimeoutMillis,
  };
  // @prisma/adapter-pg serializes JS Dates without offset; pin non-pooled sessions to UTC.
  if (shouldSetUtcStartupOption(connectionString)) {
    poolConfig.options = '-c timezone=UTC';
  }
  const pool = new pg.Pool(poolConfig);

  let closed = false;

  // Log sustained pressure without writing one log per query.
  const monitor = setInterval(() => {
    if (pool.waitingCount > 0) {
      log.warn('database.pool_wait', {
        role,
        waitingClients: pool.waitingCount,
        connections: pool.totalCount,
        limit: poolMax,
      });
    }
  }, 5000);
  monitor.unref();

  pool.on('error', err => {
    if (closed) return;
    log.error('database.pool_error', {
      dependency: 'database',
      code: classifyErrorCode(err, 'DATABASE_POOL_ERROR'),
    });
  });

  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter, transactionOptions: { maxWait: 5000, timeout: 15000 } });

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
      clearInterval(monitor);
      await prisma.$disconnect();
      await pool.end();
    },
  };
}
