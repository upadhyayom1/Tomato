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

function buildVerifiedFallbackAnswer({ orderState, eta, dispatchHistory, delayEvidence }) {
  const parts = [];
  const assignedText = orderState.assigned ? 'a rider is assigned' : 'no rider is currently assigned';
  parts.push(`Order status is ${orderState.status} (${assignedText}).`);

  if (eta.available && eta.eta_seconds === 0 && orderState.status === 'DELIVERED') {
    parts.push('The order has been delivered (ETA 0 seconds).');
  } else if (eta.available && typeof eta.eta_seconds === 'number') {
    parts.push(`Current estimated arrival is ${eta.eta_seconds} seconds based on a fresh rider location.`);
  } else {
    parts.push(`ETA is currently unavailable (${eta.reason}).`);
  }

  if (dispatchHistory) {
    const expired = dispatchHistory.offer_counts.expired;
    if (expired > 0) {
      parts.push(`${expired} rider offer${expired === 1 ? '' : 's'} expired during dispatch.`);
    }
    if (dispatchHistory.shortage_retry_count > 0) {
      parts.push(`Dispatch recorded ${dispatchHistory.shortage_retry_count} search attempt${dispatchHistory.shortage_retry_count === 1 ? '' : 's'} with no eligible riders.`);
    }
  }

  parts.push(delayEvidence.summary);
  return parts.join(' ');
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

  let answer = buildVerifiedFallbackAnswer({ orderState, eta, dispatchHistory, delayEvidence });
  let source = 'fallback';

  if (llmClient && typeof llmClient.generate === 'function') {
    try {
      const modelResponse = await llmClient.generate({
        question,
        tools: support.tools,
        facts: verifiedFacts,
        delayEvidence,
      });
      if (typeof modelResponse === 'string' && modelResponse.trim().length > 0) {
        // Always pair model prose with authoritative server-verified facts so claims stay grounded.
        answer = `${modelResponse.trim()} [Verified: status=${verifiedFacts.status}, assigned=${verifiedFacts.assigned}, eta_seconds=${verifiedFacts.eta_seconds ?? 'unavailable'}, delay=${delayEvidence.category}]`;
        source = 'model';
      }
    } catch (err) {
      log.warn('support.llm_fallback', {
        role: 'support',
        code: classifyErrorCode(err, 'LLM_UNAVAILABLE'),
      });
    }
  }

  return {
    order_id: orderId,
    source,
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
