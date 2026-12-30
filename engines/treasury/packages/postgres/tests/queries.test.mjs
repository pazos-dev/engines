import test from "node:test";
import assert from "node:assert/strict";

import { withDatabase } from "./support/database.mjs";
import {
  cancellationDto,
  createPostgresEnvironment,
  moneyDto,
  movementDto,
  UYU,
} from "./support/environment.mjs";

test("movements: cancelled state is effective after cancelMovement and matches movementAvailability", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const cancelledPayment = await environment.commands.registerPayment(
      movementDto({ date: "2026-01-15", idempotencyKey: "query-payment-cancelled" }),
    );
    const cancelledReceipt = await environment.commands.registerReceipt(
      movementDto({
        partyId: "customer-1",
        date: "2026-01-16",
        amount: moneyDto("80.00", UYU),
        idempotencyKey: "query-receipt-cancelled",
      }),
    );
    const activePayment = await environment.commands.registerPayment(
      movementDto({
        date: "2026-01-17",
        amount: moneyDto("20.00", UYU),
        idempotencyKey: "query-payment-active",
      }),
    );

    await environment.commands.cancelMovement(
      cancellationDto({
        targetKind: "payment",
        targetId: cancelledPayment.payment.id,
        idempotencyKey: "query-cancel-payment",
      }),
    );
    await environment.commands.cancelMovement(
      cancellationDto({
        targetKind: "receipt",
        targetId: cancelledReceipt.receipt.id,
        idempotencyKey: "query-cancel-receipt",
      }),
    );

    const movements = await environment.queries.movements({});
    const availability = await environment.queries.movementAvailability({});
    const expected = {
      [cancelledPayment.payment.id]: "cancelled",
      [cancelledReceipt.receipt.id]: "cancelled",
      [activePayment.payment.id]: "active",
    };
    const movementStates = Object.fromEntries(movements.items.map((item) => [item.id, item.state]));
    const availabilityStates = Object.fromEntries(
      availability.map((item) => [item.id, item.state]),
    );
    assert.deepEqual(movementStates, expected);
    assert.deepEqual(availabilityStates, expected);

    const stored = await admin.query(
      `select (select state from treasury.payments where id = $1) as payment_state,
              (select state from treasury.receipts where id = $2) as receipt_state`,
      [cancelledPayment.payment.id, cancelledReceipt.receipt.id],
    );
    assert.deepEqual(stored.rows[0], { payment_state: "active", receipt_state: "active" });
  });
});
