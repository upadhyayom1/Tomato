import { classifyQuestion } from './intent.js';
import { z } from 'zod';
import { AppError } from '../../errors/appError.js';
import { classifyErrorCode, log } from '../../logger.js';
import { orderOwnerWhere } from '../auth/authorization.js';
import { listDispatchDecisionsForOrder } from '../dispatch/decisions.js';
import { findOrderExists } from '../orders/repository.js';
import { DEFAULT_CITY } from '../riders/keys.js';
import { DEFAULT_DELAY_THRESHOLDS } from './delays.js';
import { createSupportTools } from './tools.js';

const askSchema = z.strictObject({
  order_id: z.uuid(),
  question: z.string().trim().min(1).max(1000),
});

export function validateSupportAskInput(body) {
  const parsed = askSchema.safeParse(body);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map(issue => issue.path.join('.') || 'body'))];
    throw AppError.badRequest('INVALID_INPUT', 'Invalid support request: ' + fields.join(', '));
  }
  return { orderId: parsed.data.order_id, question: parsed.data.question };
}

function answerOptions(order, eta, delay) {
  const stages = {
    PLACED: order.payment_status === 'SUCCEEDED'
      ? 'Payment is confirmed. The restaurant still needs to accept your order.'
      : 'Your order is placed. Payment confirmation is pending.',
    ACCEPTED: 'The kitchen is preparing your food.',
    READY: order.assigned
      ? 'Your food is ready and a rider has been assigned for pickup.'
      : 'Your food is ready, but no rider is currently assigned.',
    PICKED_UP: eta.available && eta.eta_seconds === 0
      ? 'Your rider is at the drop-off point. Delivery confirmation is pending.'
      : 'Your rider picked up your food and is on the way.',
    DELIVERED: 'Your order has been delivered.',
    CANCELLED: 'Your order was cancelled.',
  };
  const options = { status: stages[order.status], evidence: delay.category === 'UNKNOWN'
    ? 'The latest updates don’t show a specific reason for a delay.' : delay.summary };
  if (['CANCELLED', 'DELIVERED'].includes(order.status)) return options;
  if (order.status === 'PICKED_UP' && eta.available && eta.eta_seconds === 0) return options;
  if (eta.available) {
    const minutes = Math.ceil(eta.eta_seconds / 60);
    options.timing = minutes <= 1 ? 'Your rider is almost there.' : 'Estimated arrival in about ' + minutes + ' minutes.';
    options.detail = 'This estimate uses the latest rider location.';
  } else if (eta.travel_seconds != null) {
    const minutes = Math.max(1, Math.ceil(eta.travel_seconds / 60));
    options.timing = 'Travel after pickup should take about ' + minutes + (minutes === 1 ? ' minute.' : ' minutes.');
    options.detail = 'A live arrival estimate will appear once the assigned rider shares their location.';
  } else {
    options.timing = eta.reason === 'LOCATION_STALE'
      ? 'The last rider update is over a minute old. The arrival estimate will refresh with the next GPS update.'
      : 'Waiting for a fresh rider location to calculate arrival.';
  }
  return options;
}

function composeAnswer(intent, options, prediction) {
  const required = [options.status, options.timing, intent === 'delay' && options.evidence].filter(Boolean);
  if (prediction) {
    const allowed = Object.values(options);
    const sentences = [...new Set(prediction.sentences)];
    if (!sentences.every(s => allowed.includes(s)) || !required.every(s => sentences.includes(s))) {
      throw new Error('Unsupported answer');
    }
    return sentences.join(' ');
  }
  if (intent === 'eta' && options.timing) return [options.timing, options.status, options.detail].filter(Boolean).join(' ');
  return required.join(' ');
}

export async function answerSupportQuestion({
  prisma,
  redis,
  city = DEFAULT_CITY,
  actor,
  orderId,
  question,
  llmClient = null,
  thresholds = DEFAULT_DELAY_THRESHOLDS,
  nowMs = Date.now(),
}) {
  const ownerWhere = orderOwnerWhere(actor, orderId);
  const owned = await prisma.order.findFirst({ where: ownerWhere, select: { id: true } });
  if (!owned) {
    const exists = await findOrderExists(prisma, orderId);
    if (exists) {
      throw AppError.forbidden('FORBIDDEN', 'You do not have permission to access this resource');
    }
    throw AppError.notFound('NOT_FOUND', 'Order not found');
  }

  const support = createSupportTools({
    prisma,
    redis,
    city,
    orderId,
    thresholds,
    nowMs,
  });

  // Always ground authoritative facts directly from scoped tools.
  const [orderState, dispatchHistory, eta] = await Promise.all([
    support.tools.getOrderState(),
    support.tools.getDispatchHistory(),
    support.tools.getEta(),
  ]);
  const delayEvidence = await support.getDelayEvidence();

  const verifiedFacts = {
    order_id: orderState.order_id,
    status: orderState.status,
    payment_status: orderState.payment_status,
    assigned: orderState.assigned,
    travel_after_pickup_seconds: eta.travel_seconds ?? null,
    eta_available: eta.available,
    eta_seconds: eta.eta_seconds,
    eta_reason: eta.reason ?? null,
    eta_fresh: eta.fresh,
    expired_offer_count: dispatchHistory.offer_counts.expired,
    shortage_retry_count: dispatchHistory.shortage_retry_count,
    decision_summary: dispatchHistory.decision_summary,
  };

  let intent = classifyQuestion(question);
  let source = 'local_classifier';

  const sentences = answerOptions(orderState, eta, delayEvidence);
  let answer = composeAnswer(intent, sentences);
  if (llmClient) {
    try {
      const prediction = await llmClient.generate({ question, sentences });
      answer = composeAnswer(prediction.intent, sentences, prediction);
      intent = prediction.intent;
      source = 'groq';
    } catch (err) {
      source = 'fallback';
      log.warn('support.llm_fallback', {
        role: 'support',
        status: err.providerStatus,
        code: err.message === 'Unsupported answer' ? 'UNVERIFIED_ANSWER'
          : err.name === 'TimeoutError' ? 'TIMEOUT'
          : err.providerStatus ? 'PROVIDER_HTTP_ERROR' : classifyErrorCode(err, 'LLM_UNAVAILABLE'),
      });
    }
  }

  return {
    order_id: orderId,
    source,
    intent,
    answer,
    facts: verifiedFacts,
    delay_evidence: {
      category: delayEvidence.category,
      observed_at: delayEvidence.observed_at,
      summary: delayEvidence.summary,
    },
    tool_calls: support.toolCalls,
  };
}

export async function getAdminDelayEvidence({
  prisma,
  redis,
  city = DEFAULT_CITY,
  orderId,
  thresholds = DEFAULT_DELAY_THRESHOLDS,
  nowMs = Date.now(),
}) {
  const exists = await findOrderExists(prisma, orderId);
  if (!exists) {
    throw AppError.notFound('NOT_FOUND', 'Order not found');
  }

  const support = createSupportTools({
    prisma,
    redis,
    city,
    orderId,
    thresholds,
    nowMs,
  });

  const [orderState, dispatchHistory, eta] = await Promise.all([
    support.tools.getOrderState(),
    support.tools.getDispatchHistory(),
    support.tools.getEta(),
  ]);
  const delayEvidence = await support.getDelayEvidence();

  return {
    order_id: orderId,
    order_status: orderState.status,
    assigned: orderState.assigned,
    eta,
    dispatch_summary: dispatchHistory.offer_counts,
    decision_summary: dispatchHistory.decision_summary,
    delay_evidence: delayEvidence,
  };
}

export async function getAdminDispatchDecisions({ prisma, orderId }) {
  const exists = await findOrderExists(prisma, orderId);
  if (!exists) {
    throw AppError.notFound('NOT_FOUND', 'Order not found');
  }

  const decisions = await listDispatchDecisionsForOrder(prisma, orderId);
  return {
    order_id: orderId,
    decisions,
  };
}
