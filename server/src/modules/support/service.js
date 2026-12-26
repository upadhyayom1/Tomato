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

function renderAnswer(intent, order, eta, delay) {
  if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
    const status = 'Order status is ' + order.status + '.';
    return intent === 'delay' ? status + ' ' + delay.summary : status;
  }
  const assignment = order.assigned ? 'a rider is assigned' : 'no rider is currently assigned';
  const status = 'Order status is ' + order.status + ' (' + assignment + ').';
  const arrival = eta.available
    ? 'Estimated arrival in ' + Math.ceil(eta.eta_seconds / 60) + ' minutes based on the latest rider ping.'
    : 'ETA is currently unavailable (' + eta.reason + ').';
  if (intent === 'delay') return delay.summary + ' ' + arrival;
  if (intent === 'eta') return arrival + ' ' + status;
  return status + ' ' + arrival;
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

  // Providers may select a supported intent. Never echo model-generated claims.
  if (llmClient && typeof llmClient.generate === 'function') {
    try {
      const prediction = await llmClient.generate({ question, tools: support.tools, facts: verifiedFacts, delayEvidence });
      if (['status', 'delay', 'eta'].includes(prediction)) {
        intent = prediction;
        source = 'model';
      }
    } catch (err) {
      source = 'fallback';
      log.warn('support.llm_fallback', {
        role: 'support',
        code: classifyErrorCode(err, 'LLM_UNAVAILABLE'),
      });
    }
  }

  return {
    order_id: orderId,
    source,
    intent,
    answer: renderAnswer(intent, orderState, eta, delayEvidence),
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
