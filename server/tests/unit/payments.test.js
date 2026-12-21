import { createHmac, randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { isDuplicatePaymentEventError } from '../../src/modules/payments/service.js';
import { parseSignatureHeader, verifyWebhookSignature } from '../../src/modules/payments/signature.js';
import { parsePaymentWebhookBody } from '../../src/modules/payments/validation.js';

const SECRET = 'whsec_unit_test_secret';

function sign(rawBody, timestamp, secret = SECRET) {
  const hex = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  return `t=${timestamp},v1=${hex}`;
}

test('verifies HMAC-SHA256 over timestamp, dot, and exact raw bytes', () => {
  const now = 1700000000;
  const rawBody = Buffer.from('{  "id": "evt_1", "type": "payment.succeeded" }');
  const header = sign(rawBody, now);

  expect(verifyWebhookSignature({
    rawBody,
    headerValue: header,
    secret: SECRET,
    toleranceSeconds: 300,
    nowSeconds: now + 300,
  })).toEqual({ timestamp: now });

  // Reserialized JSON with changed whitespace must fail verification.
  const compacted = Buffer.from(JSON.stringify(JSON.parse(rawBody.toString('utf8'))));
  expect(() => verifyWebhookSignature({
    rawBody: compacted,
    headerValue: header,
    secret: SECRET,
    toleranceSeconds: 300,
    nowSeconds: now,
  })).toThrow(/Invalid webhook signature/);
});

test('rejects missing, malformed, stale, future, and wrong-secret signatures', () => {
  const now = 1700000000;
  const rawBody = Buffer.from('{"ok":true}');

  expect(() => parseSignatureHeader(undefined)).toThrow(/signature/);
  expect(() => parseSignatureHeader('t=123')).toThrow(/signature/);
  expect(() => parseSignatureHeader('t=abc,v1=' + '0'.repeat(64))).toThrow(/signature/);
  expect(() => parseSignatureHeader('t=123,t=124,v1=' + '0'.repeat(64))).toThrow(/signature/);
  expect(() => parseSignatureHeader('t=123,v1=short')).toThrow(/signature/);

  expect(() => verifyWebhookSignature({
    rawBody,
    headerValue: sign(rawBody, now - 301),
    secret: SECRET,
    toleranceSeconds: 300,
    nowSeconds: now,
  })).toThrow(/outside the allowed window/);

  expect(() => verifyWebhookSignature({
    rawBody,
    headerValue: sign(rawBody, now + 301),
    secret: SECRET,
    toleranceSeconds: 300,
    nowSeconds: now,
  })).toThrow(/outside the allowed window/);

  expect(() => verifyWebhookSignature({
    rawBody,
    headerValue: sign(rawBody, now, 'wrong-secret'),
    secret: SECRET,
    toleranceSeconds: 300,
    nowSeconds: now,
  })).toThrow(/Invalid webhook signature/);

  expect(() => verifyWebhookSignature({
    rawBody: { not: 'buffer' },
    headerValue: sign(rawBody, now),
    secret: SECRET,
  })).toThrow(/raw application\/json/);
});

test('validates webhook payload strictly and rejects unsupported event types', () => {
  const orderId = randomUUID();
  expect(parsePaymentWebhookBody(Buffer.from(JSON.stringify({
    id: 'evt_1',
    type: 'payment.succeeded',
    data: { order_id: orderId, amount: 25000 },
  })))).toEqual({
    id: 'evt_1',
    type: 'payment.succeeded',
    orderId,
    amount: 25000,
  });

  expect(() => parsePaymentWebhookBody(Buffer.from('{'))).toThrow(/Malformed JSON/);
  expect(() => parsePaymentWebhookBody(Buffer.from(JSON.stringify({
    id: 'evt_2',
    type: 'payment.refunded',
    data: { order_id: orderId, amount: 25000 },
  })))).toThrow(/Unsupported payment event type/);
  expect(() => parsePaymentWebhookBody(Buffer.from(JSON.stringify({
    id: 'evt_3',
    type: 'payment.succeeded',
    data: { order_id: 'bad', amount: 0 },
  })))).toThrow(/Invalid payment webhook payload/);
});

test('matches only PaymentEvent primary key conflicts', () => {
  expect(isDuplicatePaymentEventError({ code: 'P2002', meta: { target: ['id'] } })).toBe(true);
  expect(isDuplicatePaymentEventError({ code: 'P2002', meta: { target: 'PaymentEvent_pkey' } })).toBe(true);
  expect(isDuplicatePaymentEventError({
    code: 'P2002',
    meta: { driverAdapterError: { cause: { constraint: { fields: ['id'] } } } },
  })).toBe(true);
  expect(isDuplicatePaymentEventError({ code: 'P2002', meta: { target: ['orderId'] } })).toBe(false);
  expect(isDuplicatePaymentEventError({ code: 'P2025', meta: { target: ['id'] } })).toBe(false);
});
