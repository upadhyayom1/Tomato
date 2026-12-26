import type { OrderStatus } from '../types/domain';

export const API_BASE_URL: string =
  (import.meta.env?.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '/api';

export class ApiError extends Error {
  status: number;
  retryAfterSeconds?: number;
  code?: string;

  constructor(message: string, status: number, retryAfterSeconds?: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  token?: string | null;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const numeric = Number(header);
  if (!Number.isNaN(numeric) && numeric >= 0) return numeric;
  const parsedDate = Date.parse(header);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, Math.ceil((parsedDate - Date.now()) / 1000));
  }
  return undefined;
}

function safeErrorMessage(status: number, payload: unknown): string {
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    if (
      record.error &&
      typeof record.error === 'object' &&
      'message' in record.error &&
      typeof record.error.message === 'string'
    )
      return record.error.message;
    if (typeof record.error === 'string' && record.error.trim()) return record.error;
    if (typeof record.message === 'string' && record.message.trim()) return record.message;
  }
  switch (status) {
    case 400:
      return 'Invalid request. Please check your input and try again.';
    case 401:
      return 'Your session has expired or requires authentication.';
    case 403:
      return 'You do not have permission to perform this action.';
    case 404:
      return 'The requested resource could not be found.';
    case 409:
      return 'This action conflicts with the current order state.';
    case 429:
      return 'Too many requests. Please wait a moment before retrying.';
    case 503:
      return 'Service temporarily unavailable. Please try again shortly.';
    default:
      return `Request failed with status ${status}.`;
  }
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, token, idempotencyKey, signal } = options;
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  const url = path.startsWith('http')
    ? path
    : `${API_BASE_URL}${path.startsWith('/') ? '' : '/'}${path}`;
  const response = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: signal ?? AbortSignal.timeout(45000),
  });

  if (!response.ok) {
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    throw new ApiError(
      safeErrorMessage(response.status, parsed),
      response.status,
      parseRetryAfter(response.headers.get('Retry-After')),
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

/**
 * Existing Tomato Live REST endpoints mapped cleanly.
 */
export const tomatoApi = {
  askSupport: (orderId: string, question: string, token: string) =>
    apiRequest<{ answer?: string; message?: string; source: string; facts: {status: string; eta_seconds: number | null} }>(
      '/support/ask',
      {
        method: 'POST',
        body: { order_id: orderId, question },
        token,
      },
    ),
};
