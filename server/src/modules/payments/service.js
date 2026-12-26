import { AppError } from '../../errors/appError.js';
import {
  findPaymentEventById,
  lockOrderForPayment,
  lockPayment,
  recordSucceededPayment,
} from './repository.js';

function duplicateEventError() {
  return AppError.conflict('DUPLICATE_PAYMENT_EVENT', 'Payment event has already been processed');
}

export function isDuplicatePaymentEventError(err) {
  if (err?.code === '23505') return err.constraint === 'PaymentEvent_pkey';
  if (err?.code !== 'P2002') return false;

  const meta = err.meta ?? {};
  const target = meta.target;
  if (Array.isArray(target)) {
    return target.length === 1 && target[0] === 'id';
  }
  if (typeof target === 'string') {
    return target === 'PaymentEvent_pkey' || target === 'id';
  }

  const adapterCause = meta.driverAdapterError?.cause;
  const constraint = adapterCause?.constraint;
  if (typeof constraint === 'string' && constraint === 'PaymentEvent_pkey') {
    return true;
  }
  if (Array.isArray(constraint?.fields)) {
    return constraint.fields.length === 1 && constraint.fields[0] === 'id';
  }
  if (typeof adapterCause?.originalMessage === 'string') {
    return adapterCause.originalMessage.includes('PaymentEvent_pkey');
  }

  return meta.modelName === 'PaymentEvent' && !constraint;
}

export async function processPaymentSucceededEvent({ prisma, event }) {
  try {
    return await prisma.sqlTransaction(async tx => {
      // Follow global lock order: Order first, then Payment.
      const order = await lockOrderForPayment(tx, event.orderId);
      if (!order) {
        throw AppError.notFound('NOT_FOUND', 'Order not found');
      }

      const payment = await lockPayment(tx, event.orderId);
      if (!payment) {
        throw AppError.notFound('NOT_FOUND', 'Payment not found');
      }

      const existingEvent = await findPaymentEventById(tx, event.id);
      if (existingEvent) {
        throw duplicateEventError();
      }

      if (event.amount !== order.total) {
        throw AppError.badRequest(
          'PAYMENT_AMOUNT_MISMATCH',
          'Payment amount does not match order total',
        );
      }

      if (payment.status === 'SUCCEEDED') {
        throw AppError.conflict(
          'PAYMENT_ALREADY_SUCCEEDED',
          'Payment has already succeeded for this order',
        );
      }

      if (payment.status !== 'PENDING') {
        throw AppError.conflict(
          'PAYMENT_NOT_PENDING',
          'Payment is not eligible to succeed',
        );
      }

      if (order.status !== 'PLACED') {
        throw AppError.conflict(
          'ORDER_NOT_PAYABLE',
          'Order is not eligible for payment',
        );
      }

      await recordSucceededPayment(tx, {
        eventId: event.id,
        orderId: event.orderId,
        type: event.type,
        amount: event.amount,
      });

      // Payment alone never advances the kitchen status; the restaurant accepts in Module 09.
      return {
        received: true,
        event_id: event.id,
        order_id: event.orderId,
        payment_status: 'SUCCEEDED',
        order_status: order.status,
      };
    });
  } catch (err) {
    if (isDuplicatePaymentEventError(err)) {
      throw duplicateEventError();
    }
    throw err;
  }
}
