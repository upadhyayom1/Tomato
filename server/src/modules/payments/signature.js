import { createHmac, timingSafeEqual } from 'node:crypto';
import { DEFAULT_PAYMENT_WEBHOOK_TOLERANCE_SECONDS } from '../../config/env.js';
import { AppError } from '../../errors/appError.js';

const UNIX_SECONDS_PATTERN = /^\d+$/;
const SHA256_HEX_PATTERN = /^[0-9a-fA-F]{64}$/;

export function parseSignatureHeader(headerValue) {
  if (typeof headerValue !== 'string' || headerValue.trim().length === 0) {
    throw AppError.unauthorized('INVALID_SIGNATURE', 'Missing or invalid webhook signature');
  }

  let timestamp = null;
  let signature = null;

  for (const part of headerValue.split(',')) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      throw AppError.unauthorized('INVALID_SIGNATURE', 'Missing or invalid webhook signature');
    }

    const key = trimmed.slice(0, eqIndex);
    const value = trimmed.slice(eqIndex + 1);

    if (key === 't') {
      if (timestamp !== null || !UNIX_SECONDS_PATTERN.test(value)) {
        throw AppError.unauthorized('INVALID_SIGNATURE', 'Missing or invalid webhook signature');
      }
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed)) {
        throw AppError.unauthorized('INVALID_SIGNATURE', 'Missing or invalid webhook signature');
      }
      timestamp = parsed;
    } else if (key === 'v1') {
      if (signature !== null || !SHA256_HEX_PATTERN.test(value)) {
        throw AppError.unauthorized('INVALID_SIGNATURE', 'Missing or invalid webhook signature');
      }
      signature = value.toLowerCase();
    }
  }

  if (timestamp === null || signature === null) {
    throw AppError.unauthorized('INVALID_SIGNATURE', 'Missing or invalid webhook signature');
  }

  return { timestamp, signature };
}

export function verifyWebhookSignature({
  rawBody,
  headerValue,
  secret,
  toleranceSeconds = DEFAULT_PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
  nowSeconds = Math.floor(Date.now() / 1000),
}) {
  if (!Buffer.isBuffer(rawBody)) {
    throw AppError.badRequest('INVALID_CONTENT_TYPE', 'Webhook body must be raw application/json');
  }

  const { timestamp, signature } = parseSignatureHeader(headerValue);

  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    throw AppError.unauthorized(
      'SIGNATURE_EXPIRED',
      'Webhook signature timestamp is outside the allowed window',
    );
  }

  const expectedHex = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest('hex');

  const expectedBytes = Buffer.from(expectedHex, 'hex');
  const providedBytes = Buffer.from(signature, 'hex');

  if (expectedBytes.length !== providedBytes.length || !timingSafeEqual(expectedBytes, providedBytes)) {
    throw AppError.unauthorized('INVALID_SIGNATURE', 'Invalid webhook signature');
  }

  return { timestamp };
}
