// Explicit allowlist of known runtime error codes so raw messages never enter logs.
const KNOWN_ERROR_CODES = new Map([
  ['23505', 'DATABASE_UNIQUE_CONFLICT'],
  ['57014', 'DATABASE_QUERY_CANCELLED'],
  ['40P01', 'DATABASE_DEADLOCK'],
  ['40001', 'DATABASE_WRITE_CONFLICT'],
  ['P2024', 'DATABASE_POOL_TIMEOUT'],
  ['P2028', 'DATABASE_TRANSACTION_ERROR'],
  ['P2034', 'DATABASE_WRITE_CONFLICT'],
  ['P1001', 'DATABASE_UNAVAILABLE'],
  ['P1017', 'DATABASE_CONNECTION_CLOSED'],
  ['P2010', 'DATABASE_QUERY_FAILED'],
  ['P2002', 'DATABASE_UNIQUE_CONFLICT'],
  ['ECONNREFUSED', 'CONNECTION_REFUSED'],
  ['ECONNRESET', 'CONNECTION_RESET'],
  ['ETIMEDOUT', 'CONNECTION_TIMEOUT'],
  ['ENOTFOUND', 'HOST_NOT_FOUND'],
  ['EAI_AGAIN', 'DNS_TEMPORARY_FAILURE'],
  ['EPIPE', 'BROKEN_PIPE'],
  ['EADDRINUSE', 'PORT_IN_USE'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'TLS_HOST_MISMATCH'],
  ['DEPTH_ZERO_SELF_SIGNED_CERT', 'TLS_CERT_INVALID'],
  ['SELF_SIGNED_CERT_IN_CHAIN', 'TLS_CERT_INVALID'],
  ['CERT_HAS_EXPIRED', 'TLS_CERT_EXPIRED'],
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'TLS_CERT_INVALID'],
  ['TIMEOUT', 'TIMEOUT'],
  ['DATABASE_UNAVAILABLE', 'DATABASE_UNAVAILABLE'],
  ['REDIS_UNAVAILABLE', 'REDIS_UNAVAILABLE'],
  ['CONFIG_UNAVAILABLE', 'CONFIG_UNAVAILABLE'],
  ['08000', 'DATABASE_CONNECTION_ERROR'],
  ['08001', 'DATABASE_CONNECTION_ERROR'],
  ['08003', 'DATABASE_CONNECTION_ERROR'],
  ['08006', 'DATABASE_CONNECTION_ERROR'],
  ['28P01', 'DATABASE_AUTH_FAILED'],
  ['3D000', 'DATABASE_NOT_FOUND'],
  ['53300', 'DATABASE_TOO_MANY_CONNECTIONS'],
  ['57P01', 'DATABASE_SHUTDOWN'],
  ['57P02', 'DATABASE_SHUTDOWN'],
  ['57P03', 'DATABASE_STARTING'],
]);

export function classifyErrorCode(err, fallback = 'INTERNAL_ERROR') {
  const rawCode = typeof err?.code === 'string' ? err.code : '';
  if (KNOWN_ERROR_CODES.has(rawCode)) return KNOWN_ERROR_CODES.get(rawCode);

  const message = typeof err?.message === 'string' ? err.message : '';
  if (message.startsWith('NOAUTH')) return 'REDIS_AUTH_REQUIRED';
  if (message.startsWith('WRONGPASS')) return 'REDIS_AUTH_FAILED';
  if (message.startsWith('NOPERM')) return 'CONFIG_UNAVAILABLE';
  if (message.startsWith('READONLY')) return 'REDIS_READONLY';
  if (message.includes('Command timed out')) return 'TIMEOUT';
  if (message.includes('Connection is closed')) return 'CONNECTION_CLOSED';
  if (message.includes('Stream isn\'t writeable')) return 'CONNECTION_CLOSED';

  return fallback;
}

// Only pass stable event names, codes, and allowlisted scalars. Never serialize requests or exceptions.
function write(
  level,
  event,
  {
    code,
    requestId,
    status,
    method,
    route,
    port,
    dependency,
    role,
    queue,
    jobId,
    attempt,
    durationMs,
    signal,
    concurrency,
    policy,
    radiusMeters,
    surgeActive,
    waitingOrders,
    availableSlots,
    waitingClients,
    connections,
    limit,
  } = {},
) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    event,
    code,
    request_id: requestId,
    status,
    method,
    route,
    port,
    dependency,
    role,
    queue,
    job_id: jobId,
    attempt,
    duration_ms: durationMs,
    signal,
    concurrency,
    policy,
    radius_m: radiusMeters,
    surge_active: surgeActive,
    waiting_orders: waitingOrders,
    available_slots: availableSlots,
    waiting_clients: waitingClients,
    connections,
    limit,
  });
  if (level === 'info') console.log(line);
  else console.error(line);
}

export const log = {
  info: (event, fields) => write('info', event, fields),
  warn: (event, fields) => write('warn', event, fields),
  error: (event, fields) => write('error', event, fields),
  requestError(res, status, code) {
    write(status < 500 ? 'warn' : 'error', 'http.request_failed', {
      requestId: res.locals.requestId,
      method: res.req.method,
      status,
      code,
    });
  },
  workerError(event, { queue, role = 'worker', jobId, attempt, durationMs, code } = {}) {
    write('error', event, { queue, role, jobId, attempt, durationMs, code });
  },
};
