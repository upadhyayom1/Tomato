export async function lockOrderForPayment(tx, orderId) {
  const rows = await tx.sql`
    SELECT id, total, status
    FROM "Order"
    WHERE id = ${orderId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function lockPayment(tx, orderId) {
  const rows = await tx.sql`
    SELECT "orderId", status
    FROM "Payment"
    WHERE "orderId" = ${orderId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function findPaymentEventById(tx, eventId) {
  const [row] = await tx.sql`SELECT id FROM "PaymentEvent" WHERE id = ${eventId}`;
  return row;
}

export async function recordSucceededPayment(tx, { eventId, orderId, type, amount }) {
  await tx.sql`
    WITH receipt AS (
      INSERT INTO "PaymentEvent" (id, "orderId", type, amount)
      VALUES (${eventId}, ${orderId}::uuid, ${type}, ${amount})
      RETURNING "orderId"
    )
    UPDATE "Payment" SET status = 'SUCCEEDED'
    WHERE "orderId" = (SELECT "orderId" FROM receipt)
  `;
}
