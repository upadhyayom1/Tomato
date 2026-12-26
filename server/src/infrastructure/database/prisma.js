import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import pg from 'pg';
import { classifyErrorCode, log } from '../../logger.js';
import { withTimeout } from '../timeouts.js';

// Keep Prisma's parameterized SQL templates, but send the high-volume
// statements directly through its existing node-postgres pool. This avoids
// compiling an ORM query for each individual lock, counter and state change.
function sqlFor(connection) {
  return async (strings, ...values) => {
    const statement = Prisma.sql(strings, ...values);
    const result = await connection.query(statement.text, statement.values);
    return result.rows;
  };
}

function sqlExtension(pool) {
  return {
    name: 'pooledSql',
    client: {
      sql: sqlFor(pool),
      async sqlTransaction(work) {
        const client = await pool.connect();
        let discard = false;
        try {
          await client.query("BEGIN; SET LOCAL statement_timeout = '15s'; SET LOCAL idle_in_transaction_session_timeout = '15s'");
          const result = await work({ sql: sqlFor(client) });
          await client.query('COMMIT');
          return result;
        } catch (error) {
          try {
            await client.query('ROLLBACK');
          } catch {
            discard = true;
          }
          throw error;
        } finally {
          client.release(discard);
        }
      },
    },
  };
}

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
  const prisma = new PrismaClient({ adapter, transactionOptions: { maxWait: 5000, timeout: 15000 } }).$extends(sqlExtension(pool));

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
