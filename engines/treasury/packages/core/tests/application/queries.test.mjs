import test from "node:test";
import assert from "node:assert/strict";

import {
  allocationDto,
  assertDomainError,
  cancellationDto,
  createEnvironment,
  moneyDto,
  movementDto,
  obligationDto,
  reconciliationDto,
  UYU,
} from "./support.mjs";

test("derivedBalance subtracts notes and active allocations from the obligation snapshot (DT5)", async () => {
  const environment = createEnvironment();
  const payment = await environment.commands.registerPayment(
    movementDto({
      amount: moneyDto("1000.00", UYU),
      idempotencyKey: "payment-derived",
    }),
  );
  const obligation = obligationDto({
    id: "obligation-1",
    obligationAmount: moneyDto("1000.00", UYU),
  });
  const first = await environment.commands.recordAllocation(
    allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("200.00", UYU),
      obligation,
      idempotencyKey: "derived-a1",
    }),
  );
  await environment.commands.recordAllocation(
    allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("150.00", UYU),
      obligation,
      idempotencyKey: "derived-a2",
    }),
  );
  await environment.commands.recordAllocation(
    allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("400.00", UYU),
      obligation: obligationDto({
        id: "obligation-2",
        obligationAmount: moneyDto("500.00", UYU),
      }),
      idempotencyKey: "derived-a3",
    }),
  );
  const cancelled = await environment.commands.recordAllocation(
    allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("50.00", UYU),
      obligation,
      idempotencyKey: "derived-a4",
    }),
  );
  await environment.commands.cancelMovement(
    cancellationDto({
      targetKind: "allocation",
      targetId: cancelled.allocation.id,
      reason: "duplicate allocation",
      idempotencyKey: "derived-cancel",
    }),
  );

  const balance = await environment.queries.derivedBalance({
    obligationId: "obligation-1",
    obligationAmount: moneyDto("1000.00", UYU),
    noteAmounts: [moneyDto("100.00", UYU), moneyDto("50.00", UYU)],
  });
  assert.equal(balance.obligationId, "obligation-1");
  assert.deepEqual(balance.balance, moneyDto("500.00", UYU));

  const other = await environment.queries.derivedBalance({
    obligationId: "obligation-2",
    obligationAmount: moneyDto("500.00", UYU),
  });
  assert.deepEqual(other.balance, moneyDto("100.00", UYU));
  assert.ok(first.allocation.id !== cancelled.allocation.id);

  await assert.rejects(
    environment.queries.derivedBalance({
      obligationId: "obligation-1",
      obligationAmount: moneyDto("100.00", UYU),
      noteAmounts: [moneyDto("120.00", UYU)],
    }),
    (error) => assertDomainError(error, "DerivedBalanceNegativeBalanceError"),
  );
});

test("movements keyset pagination is deterministic and does not skip or repeat rows", async () => {
  const environment = createEnvironment();
  const p1 = await environment.commands.registerPayment(
    movementDto({ date: "2026-01-10", idempotencyKey: "mov-p1" }),
  );
  const r1 = await environment.commands.registerReceipt(
    movementDto({ date: "2026-01-10", idempotencyKey: "mov-r1" }),
  );
  const p2 = await environment.commands.registerPayment(
    movementDto({ date: "2026-01-11", idempotencyKey: "mov-p2" }),
  );
  const r2 = await environment.commands.registerReceipt(
    movementDto({ date: "2026-01-12", idempotencyKey: "mov-r2" }),
  );

  const expected = [
    { kind: "payment", id: p1.payment.id, date: "2026-01-10" },
    { kind: "receipt", id: r1.receipt.id, date: "2026-01-10" },
    { kind: "payment", id: p2.payment.id, date: "2026-01-11" },
    { kind: "receipt", id: r2.receipt.id, date: "2026-01-12" },
  ].toSorted(
    (left, right) =>
      left.date.localeCompare(right.date) ||
      left.kind.localeCompare(right.kind) ||
      left.id.localeCompare(right.id),
  );

  const first = await environment.queries.movements({ limit: 2 });
  assert.equal(first.items.length, 2);
  assert.equal(typeof first.nextCursor, "string");
  assert.deepEqual(
    first.items.map((item) => ({ kind: item.kind, id: item.id, date: item.date })),
    expected.slice(0, 2),
  );

  // Un movimiento insertado antes del cursor no aparece ni duplica filas ya vistas.
  await environment.commands.registerPayment(
    movementDto({ date: "2026-01-05", idempotencyKey: "mov-older" }),
  );
  const second = await environment.queries.movements({
    cursor: first.nextCursor,
    limit: 2,
  });
  assert.equal(second.items.length, 2);
  assert.equal(second.nextCursor, null);
  assert.deepEqual(
    [...first.items, ...second.items].map((item) => ({ kind: item.kind, id: item.id })),
    expected.map((item) => ({ kind: item.kind, id: item.id })),
  );

  const all = await environment.queries.movements({ limit: 10 });
  assert.equal(all.items.length, 5);
  assert.equal(all.items[0].date, "2026-01-05");
  assert.equal(all.nextCursor, null);

  await assert.rejects(environment.queries.movements({ cursor: "not-a-cursor" }), (error) =>
    assertDomainError(error, "InvalidPageCursorError"),
  );
  await assert.rejects(environment.queries.movements({ limit: 0 }), (error) =>
    assertDomainError(error, "InvalidPageLimitError"),
  );
});

test("movementAvailability lists advances with current available amounts and filters", async () => {
  const environment = createEnvironment();
  const receipt = await environment.commands.registerReceipt(
    movementDto({
      date: "2026-01-09",
      amount: moneyDto("50.00", UYU),
      idempotencyKey: "availability-receipt",
    }),
  );
  const payment = await environment.commands.registerPayment(
    movementDto({
      date: "2026-01-10",
      amount: moneyDto("100.00", UYU),
      idempotencyKey: "availability-payment",
    }),
  );
  const allocation = await environment.commands.recordAllocation(
    allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("60.00", UYU),
      obligation: obligationDto({
        id: "obligation-availability",
        obligationAmount: moneyDto("100.00", UYU),
      }),
      idempotencyKey: "availability-allocation",
    }),
  );

  const all = await environment.queries.movementAvailability({});
  assert.equal(all.length, 2);
  assert.equal(all[0].kind, "receipt");
  assert.equal(all[0].id, receipt.receipt.id);
  assert.deepEqual(all[0].availableAmount, moneyDto("50.00", UYU));
  assert.equal(all[0].isAdvance, true);
  assert.equal(all[1].kind, "payment");
  assert.equal(all[1].id, payment.payment.id);
  assert.deepEqual(all[1].availableAmount, moneyDto("40.00", UYU));
  assert.equal(all[1].isAdvance, false);

  const advances = await environment.queries.movementAvailability({ advanceOnly: true });
  assert.equal(advances.length, 1);
  assert.equal(advances[0].kind, "receipt");

  const payments = await environment.queries.movementAvailability({ kind: "payment" });
  assert.equal(payments.length, 1);
  assert.equal(payments[0].id, payment.payment.id);

  await environment.commands.cancelMovement(
    cancellationDto({
      targetKind: "allocation",
      targetId: allocation.allocation.id,
      reason: "released advance",
      idempotencyKey: "availability-cancel",
    }),
  );
  const restored = await environment.queries.movementAvailability({ advanceOnly: true });
  assert.equal(restored.length, 2);
});

test("movements exposes effective cancelled state while movementAvailability agrees", async () => {
  const environment = createEnvironment();
  const cancelledPayment = await environment.commands.registerPayment(
    movementDto({ date: "2026-01-10", idempotencyKey: "movements-cancel-payment" }),
  );
  const cancelledReceipt = await environment.commands.registerReceipt(
    movementDto({ date: "2026-01-11", idempotencyKey: "movements-cancel-receipt" }),
  );
  const activePayment = await environment.commands.registerPayment(
    movementDto({ date: "2026-01-12", idempotencyKey: "movements-active-payment" }),
  );
  await environment.commands.cancelMovement(
    cancellationDto({
      targetKind: "payment",
      targetId: cancelledPayment.payment.id,
      idempotencyKey: "cancel-movements-payment",
    }),
  );
  await environment.commands.cancelMovement(
    cancellationDto({
      targetKind: "receipt",
      targetId: cancelledReceipt.receipt.id,
      idempotencyKey: "cancel-movements-receipt",
    }),
  );

  const movements = await environment.queries.movements({});
  assert.deepEqual(
    movements.items.map((item) => [item.id, item.state]),
    [
      [cancelledPayment.payment.id, "cancelled"],
      [cancelledReceipt.receipt.id, "cancelled"],
      [activePayment.payment.id, "active"],
    ],
  );
  const availability = await environment.queries.movementAvailability({});
  assert.deepEqual(
    availability.map((item) => [item.id, item.state]),
    [
      [cancelledPayment.payment.id, "cancelled"],
      [cancelledReceipt.receipt.id, "cancelled"],
      [activePayment.payment.id, "active"],
    ],
  );
  const stored = await environment.unitOfWork.runRead(environment.scope, async (tx) => ({
    payments: await tx.payments.list(),
    receipts: await tx.receipts.list(),
  }));
  assert.deepEqual(
    stored.payments.map((payment) => payment.state),
    ["active", "active"],
  );
  assert.deepEqual(
    stored.receipts.map((receipt) => receipt.state),
    ["active"],
  );
});

test("reconciliationStatus reports reconciled and unreconciled movements", async () => {
  const environment = createEnvironment();
  const payment = await environment.commands.registerPayment(
    movementDto({ idempotencyKey: "status-payment" }),
  );
  const receipt = await environment.commands.registerReceipt(
    movementDto({ idempotencyKey: "status-receipt" }),
  );
  await environment.commands.reconcileMovement(
    reconciliationDto({
      targetKind: "payment",
      targetId: payment.payment.id,
      statementReference: "statement-status",
      idempotencyKey: "status-reconcile",
    }),
  );

  const paymentStatus = await environment.queries.reconciliationStatus({
    targetKind: "payment",
    targetId: payment.payment.id,
  });
  assert.equal(paymentStatus.reconciled, true);
  assert.equal(paymentStatus.reconciliation.statementReference, "statement-status");

  const receiptStatus = await environment.queries.reconciliationStatus({
    targetKind: "receipt",
    targetId: receipt.receipt.id,
  });
  assert.equal(receiptStatus.reconciled, false);
  assert.equal(receiptStatus.reconciliation, null);

  await assert.rejects(
    environment.queries.reconciliationStatus({
      targetKind: "allocation",
      targetId: receipt.receipt.id,
    }),
    (error) => assertDomainError(error, "InvalidReconciliationTargetKindError"),
  );
});
