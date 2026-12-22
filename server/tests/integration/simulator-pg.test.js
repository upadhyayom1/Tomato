import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runSimulation } from '../../scripts/simulator/engine.js';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/infrastructure/database/prisma.js';
import { createDispatchQueue } from '../../src/infrastructure/queues/dispatchQueue.js';
import { closeRedisClient, ensureRedisConnected } from '../../src/infrastructure/redis/client.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';
import { startOutboxRelay } from '../../src/modules/dispatch/outbox.js';
import { startDispatchReconciler } from '../../src/modules/dispatch/reconciler.js';
import { createTrackingHub } from '../../src/modules/tracking/hub.js';
import { createDispatchWorker } from '../../src/workers/dispatch.js';

function hasBinary(cmd) {
  return spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0;
}

const available = hasBinary('initdb') && hasBinary('pg_ctl') && hasBinary('redis-server');
const JWT_SECRET = 'pg-sim-jwt-secret-with-at-least-32-characters';
const WEBHOOK_SECRET = 'whsec_simulator_test';

async function waitForFile(filePath, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

describe.skipIf(!available)('G2 end-to-end simulator checkpoint', () => {
  let dir;
  let redisProc;
  let database;
  let redisClients = [];
  let stopRelay;
  let stopReconciler;
  let worker;
  let queue;
  let trackingHub;
  let server;
  let baseUrl;
  const prefix = `sim-${randomUUID().slice(0, 8)}`;
  const city = `sim-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-g2-'));
    execFileSync('initdb', ['-D', join(dir, 'pg'), '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'], {
      stdio: 'ignore',
    });
    execFileSync('pg_ctl', ['-D', join(dir, 'pg'), '-l', join(dir, 'pg.log'), '-o', `-k ${dir} -c listen_addresses=''`, '-w', 'start'], {
      stdio: 'ignore',
    });

    const redisSocket = join(dir, 'redis.sock');
    redisProc = spawn('redis-server', [
      '--port', '0',
      '--unixsocket', redisSocket,
      '--unixsocketperm', '700',
      '--save', '',
      '--appendonly', 'no',
      '--dir', dir,
      '--maxmemory-policy', 'noeviction',
    ], { stdio: 'ignore' });
    await waitForFile(redisSocket);

    const directUrl = `postgresql://${userInfo().username}@localhost/postgres?host=${dir}`;
    execFileSync('npm', ['run', 'db:migrate'], {
      env: { ...process.env, DIRECT_URL: directUrl },
      stdio: 'ignore',
    });

    database = createDatabase({ connectionString: directUrl, poolMax: 10 });
    const Redis = (await import('ioredis')).default;
    const makeClient = opts => new Redis({ path: redisSocket, lazyConnect: true, ...opts });
    const apiRedis = makeClient({ maxRetriesPerRequest: 2, enableOfflineQueue: false });
    const queueClient = makeClient({ maxRetriesPerRequest: 2, enableOfflineQueue: false });
    const workerClient = makeClient({ maxRetriesPerRequest: null, enableOfflineQueue: true });
    const subscriberClient = makeClient({ maxRetriesPerRequest: null, enableReadyCheck: true });
    redisClients = [apiRedis, queueClient, workerClient, subscriberClient];
    await Promise.all(redisClients.map(c => ensureRedisConnected(c)));

    queue = createDispatchQueue(queueClient, { prefix });
    worker = createDispatchWorker({
      connection: workerClient,
      prisma: database.prisma,
      redis: apiRedis,
      city,
      prefix,
      concurrency: 4,
    });
    stopRelay = startOutboxRelay({ prisma: database.prisma, queue, intervalMs: 100 });
    stopReconciler = startDispatchReconciler({ prisma: database.prisma, intervalMs: 500, strandedAfterSeconds: 2 });

    trackingHub = createTrackingHub({ subscriber: subscriberClient, city });
    const app = createApp({
      prisma: database.prisma,
      redis: apiRedis,
      trackingHub,
      city,
      tokenService: createTokenService({ secret: JWT_SECRET }),
      enableEvalActors: true,
      paymentWebhookSecret: WEBHOOK_SECRET,
    });

    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }, 25000);

  afterAll(async () => {
    stopRelay?.();
    stopReconciler?.();
    await new Promise(resolve => server?.close(() => resolve()));
    await worker?.close();
    await queue?.close();
    await trackingHub?.close();
    await Promise.allSettled(redisClients.map(c => closeRedisClient(c)));
    await database?.close();
    if (redisProc) {
      redisProc.kill('SIGTERM');
      await new Promise(resolve => redisProc.once('exit', resolve));
    }
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'pg'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('drains 24 orders across 6 capacity-two riders via public APIs with all M1-M7 checks and zero DB mismatches', async () => {
    const summary = await runSimulation({
      baseUrl,
      webhookSecret: WEBHOOK_SECRET,
      orders: 24,
      riders: 6,
      restaurants: 3,
      customers: 6,
      riderCapacity: 2,
      arrivalWindowSeconds: 0,
      pingIntervalMs: 5000,
      pollIntervalMs: 100,
      pickupDelayMs: 60,
      deliverDelayMs: 80,
      maxDrainMs: 20_000,
    });

    console.log(JSON.stringify({ metric: 'g2_simulator_summary', ...summary }));

    expect(summary.failed).toBe(0);
    expect(summary.remaining).toBe(0);
    expect(summary.completed).toBe(24);
    expect(summary.peak_observed_active).toBeLessThanOrEqual(12);
    expect(summary.sse_first_event_ms).toBeGreaterThanOrEqual(0);
    expect(summary.checks).toEqual({
      idempotency_replay: true,
      idempotency_conflict_409: true,
      duplicate_webhook_409: true,
      support_where_ok: true,
      support_why_ok: true,
    });

    const mismatches = await database.prisma.$queryRaw`
      SELECT r.id, r.reserved, r.active
      FROM "Rider" r
      WHERE r.reserved <> (
        SELECT count(*) FROM "Offer" o WHERE o."riderId" = r.id AND o.status = 'PENDING'
      ) OR r.active <> (
        SELECT count(*) FROM "Assignment" a WHERE a."riderId" = r.id AND a."releasedAt" IS NULL
      )
    `;
    expect(mismatches).toEqual([]);
    expect(await database.prisma.order.count({ where: { status: 'DELIVERED' } })).toBe(24);
    expect(await database.prisma.rider.count({ where: { OR: [{ reserved: { not: 0 } }, { active: { not: 0 } }] } })).toBe(0);
  }, 30000);
});
