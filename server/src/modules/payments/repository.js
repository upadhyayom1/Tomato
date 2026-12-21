export async function lockOrderForPayment(tx, orderId) {
  const rows = await tx.$queryRaw`
    SELECT id, total, status
    FROM "Order"
    WHERE id = ${orderId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function lockPayment(tx, orderId) {
  const rows = await tx.$queryRaw`
    SELECT "orderId", status
    FROM "Payment"
    WHERE "orderId" = ${orderId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export function findPaymentEventById(tx, eventId) {
  return tx.paymentEvent.findUnique({
    where: { id: eventId },
    select: { id: true, orderId: true },
  });
}

export async function recordSucceededPayment(tx, { eventId, orderId, type, amount }) {
  await tx.paymentEvent.create({
    data: {
      id: eventId,
      orderId,
      type,
      amount,
    },
  });

  await tx.payment.update({
    where: { orderId },
    data: { status: 'SUCCEEDED' },
  });
}
