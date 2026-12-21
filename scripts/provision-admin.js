import { configErrorCode, readAuthConfig, readDatabaseConfig } from '../src/config/env.js';
import { createDatabase } from '../src/infrastructure/database/prisma.js';
import { classifyErrorCode, log } from '../src/logger.js';
import { provisionAdmin } from '../src/modules/auth/provisioning.js';
import { createTokenService } from '../src/modules/auth/tokens.js';

const CLI_ERROR_CODES = new Set(['INVALID_ARGS', 'INVALID_TTL']);

function parseArgs(argv) {
  let ttlSeconds;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--ttl' && argv[i + 1]) {
      ttlSeconds = Number(argv[i + 1]);
      i += 1;
    } else {
      throw Object.assign(new Error('INVALID_ARGS'), { code: 'INVALID_ARGS' });
    }
  }

  if (ttlSeconds !== undefined && (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 86400)) {
    throw Object.assign(new Error('INVALID_TTL'), { code: 'INVALID_TTL' });
  }

  return { ttlSeconds };
}

async function run() {
  let dbConfig;
  let authConfig;
  try {
    dbConfig = readDatabaseConfig(process.env);
    authConfig = readAuthConfig(process.env);
  } catch (err) {
    log.error('admin.config_failed', { role: 'admin', code: configErrorCode(err) });
    process.exitCode = 1;
    return;
  }

  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    const code = CLI_ERROR_CODES.has(err?.code) ? err.code : 'INVALID_ARGS';
    log.error('admin.invalid_args', { role: 'admin', code });
    process.exitCode = 1;
    return;
  }

  const database = createDatabase({
    connectionString: dbConfig.DATABASE_URL,
    poolMax: 1,
  });
  const tokenService = createTokenService({
    secret: authConfig.JWT_SECRET,
    issuer: authConfig.JWT_ISSUER,
    audience: authConfig.JWT_AUDIENCE,
    ttlSeconds: authConfig.JWT_TTL_SECONDS,
  });

  try {
    const admin = await provisionAdmin({
      prisma: database.prisma,
      tokenService,
      ttlSeconds: args.ttlSeconds,
    });
    // Emit credentials directly on stdout for the operator; never pass tokens to logger.
    process.stdout.write(JSON.stringify({
      id: admin.id,
      role: admin.role,
      token: admin.token,
      expires_in_seconds: admin.expiresInSeconds,
    }) + '\n');
  } catch (err) {
    log.error('admin.provision_failed', {
      role: 'admin',
      code: classifyErrorCode(err, 'DATABASE_ERROR'),
    });
    process.exitCode = 1;
  } finally {
    await database.close().catch(() => {});
  }
}

void run();
