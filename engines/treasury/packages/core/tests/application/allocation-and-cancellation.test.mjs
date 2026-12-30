import test from "node:test";
import assert from "node:assert/strict";

import { Allocation, Money, PaymentId } from "../../dist/index.js";
import {
  allocationDto,
  assertDomainError,
  cancellationDto,
  createEnvironment,
  moneyDto,
  movementDto,
  obligationDto,
  rateDto,
  USD,
  UYU,
} from "./support.mjs";

test("recordAllocation allocates a foreign-currency advance and freezes the rate in the event", async () => {
  const environment = createEnvironment();
  const payment = await environment.commands.registerPayment(
    movementDto({
      amount: moneyDto("10.00", USD),
      idempotencyKey: "payment-fx",
    }),
  );
  const dto = allocationDto({
    paymentId: payment.payment.id,
    amount: moneyDto("10.00", USD),
    obligation: obligationDto({
      id: "obligation-fx",
      obligationAmount: moneyDto("500.00", UYU),
    }),
    exchangeRate: rateDto("40.5", USD, UYU),
    idempotencyKey: "allocation-fx",
  });

  const created = await environment.commands.recordAllocation(dto);
  assert.equal(created.status, "created");
  assert.equal(created.allocation.idempotencyKey, "allocation-fx");
  assert.equal(created.allocation.sourceKind, "payment");
  assert.equal(created.allocation.paymentId, payment.payment.id);
  assert.equal(created.allocation.receiptId, null);
  assert.deepEqual(created.allocation.amount, moneyDto("10.00", USD));
  assert.deepEqual(created.allocation.appliedAmount, moneyDto("405.00", UYU));
  assert.equal(created.allocation.exchangeRate.factor, "40.5");
  assert.equal(created.allocation.obligation.id, "obligation-fx");

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 2);
  const event = outbox[1];
  assert.equal(event.topic, "treasury.allocation-recorded");
  assert.equal(event.payloadVersion, 1);
  assert.equal(event.payload.payloadVersion, 1);
  assert.equal(event.payload.allocationId, created.allocation.id);
  assert.equal(event.payload.sourceKind, "payment");
  assert.equal(event.payload.exchangeRate.factor, "40.5");
  assert.deepEqual(event.payload.appliedAmount, moneyDto("405.00", UYU));
  assert.equal(event.payload.obligation.id, "obligation-fx");

  const replay = await environment.commands.recordAllocation(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.allocation.id, created.allocation.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 2);

  await assert.rejects(
    environment.commands.recordAllocation({
      ...dto,
      amount: moneyDto("5.00", USD),
    }),
    (error) => assertDomainError(error, "IdempotencyKeyConflictError"),
  );
});

test("recordAllocation allocates from a receipt and tracks receipt availability", async () => {
  const environment = createEnvironment();
  const receipt = await environment.commands.registerReceipt(
    movementDto({
      amount: moneyDto("100.00", UYU),
      idempotencyKey: "receipt-advance",
    }),
  );
  const created = await environment.commands.recordAllocation(
    allocationDto({
      receiptId: receipt.receipt.id,
      amount: moneyDto("30.00", UYU),
      obligation: obligationDto({
        id: "obligation-receipt",
        direction: "receivable",
        obligationAmount: moneyDto("50.00", UYU),
      }),
      idempotencyKey: "allocation-receipt",
    }),
  );
  assert.equal(created.allocation.sourceKind, "receipt");
  assert.equal(created.allocation.receiptId, receipt.receipt.id);
  assert.equal(created.allocation.paymentId, null);
  assert.deepEqual(created.allocation.appliedAmount, moneyDto("30.00", UYU));

  const availability = await environment.queries.movementAvailability({ kind: "receipt" });
  assert.equal(availability.length, 1);
  assert.deepEqual(availability[0].availableAmount, moneyDto("70.00", UYU));
  assert.equal(availability[0].isAdvance, false);
});

test("recordAllocation rejects over-allocation through the command and keeps state unchanged", async () => {
  const environment = createEnvironment();
  const payment = await environment.commands.registerPayment(
    movementDto({
      amount: moneyDto("100.00", USD),
      idempotencyKey: "payment-over",
    }),
  );
  const obligation = obligationDto({
    id: "obligation-over",
    obligationAmount: moneyDto("100.00", USD),
  });
  await environment.commands.recordAllocation(
    allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("70.00", USD),
      obligation,
      idempotencyKey: "allocation-70",
    }),
  );

  await assert.rejects(
    environment.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        amount: moneyDto("40.00", USD),
        obligation,
        idempotencyKey: "allocation-over-payment",
      }),
    ),
    (error) => assertDomainError(error, "AllocationExceedsPaymentAvailabilityError"),
  );
  await assert.rejects(
    environment.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        amount: moneyDto("25.00", USD),
        obligation: obligationDto({
          id: "obligation-small",
          obligationAmount: moneyDto("20.00", USD),
        }),
        idempotencyKey: "allocation-over-obligation",
      }),
    ),
    (error) => assertDomainError(error, "AllocationExceedsObligationBalanceError"),
  );

  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 2);
  const beforeRetry = await environment.queries.movementAvailability({ kind: "payment" });
  assert.deepEqual(beforeRetry[0].availableAmount, moneyDto("30.00", USD));

  const retried = await environment.commands.recordAllocation(
    allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("30.00", USD),
      obligation,
      idempotencyKey: "allocation-over-payment",
    }),
  );
  assert.equal(retried.status, "created");
  const afterRetry = await environment.queries.movementAvailability({ kind: "payment" });
  assert.deepEqual(afterRetry[0].availableAmount, moneyDto("0.00", USD));
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 3);
});

test("recordAllocation rejects missing source and unknown movement", async () => {
  const environment = createEnvironment();
  await assert.rejects(
    environment.commands.recordAllocation(
      allocationDto({
        amount: moneyDto("10.00", UYU),
        obligation: obligationDto({ obligationAmount: moneyDto("100.00", UYU) }),
        idempotencyKey: "allocation-missing-source",
      }),
    ),
    (error) => assertDomainError(error, "AllocationMissingSourceError"),
  );
  await assert.rejects(
    environment.commands.recordAllocation(
      allocationDto({
        paymentId: "missing-payment",
        amount: moneyDto("10.00", UYU),
        obligation: obligationDto({ obligationAmount: moneyDto("100.00", UYU) }),
        idempotencyKey: "allocation-missing-payment",
      }),
    ),
    (error) => error instanceof Error && error.name === "SettlementTargetNotFoundError",
  );
});

test("cancelMovement reverses an allocation with a reason and restores availability", async () => {
  const environment = createEnvironment();
  const payment = await environment.commands.registerPayment(
    movementDto({
      amount: moneyDto("100.00", UYU),
      idempotencyKey: "payment-cancel",
    }),
  );
  const allocation = await environment.commands.recordAllocation(
    allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("60.00", UYU),
      obligation: obligationDto({
        id: "obligation-cancel",
        obligationAmount: moneyDto("100.00", UYU),
      }),
      idempotencyKey: "allocation-cancel",
    }),
  );
  const before = await environment.queries.movementAvailability({ kind: "payment" });
  assert.deepEqual(before[0].availableAmount, moneyDto("40.00", UYU));
  assert.equal(before[0].isAdvance, false);

  const dto = cancellationDto({
    targetKind: "allocation",
    targetId: allocation.allocation.id,
    reason: "wrong obligation",
    idempotencyKey: "cancel-allocation",
  });
  const created = await environment.commands.cancelMovement(dto);
  assert.equal(created.status, "created");
  assert.equal(created.cancellation.targetKind, "allocation");
  assert.equal(created.cancellation.targetId, allocation.allocation.id);
  assert.equal(created.cancellation.reason, "wrong obligation");
  assert.deepEqual(created.cancellation.amount, moneyDto("60.00", UYU));

  const after = await environment.queries.movementAvailability({ kind: "payment" });
  assert.deepEqual(after[0].availableAmount, moneyDto("100.00", UYU));
  assert.equal(after[0].isAdvance, true);

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 3);
  const event = outbox[2];
  assert.equal(event.topic, "treasury.movement-cancelled");
  assert.equal(event.payloadVersion, 1);
  assert.equal(event.payload.payloadVersion, 1);
  assert.equal(event.payload.cancellationId, created.cancellation.id);
  assert.equal(event.payload.targetKind, "allocation");
  assert.equal(event.payload.targetId, allocation.allocation.id);
  assert.equal(event.payload.reason, "wrong obligation");

  const replay = await environment.commands.cancelMovement(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.cancellation.id, created.cancellation.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 3);

  await assert.rejects(
    environment.commands.cancelMovement({
      ...dto,
      idempotencyKey: "cancel-allocation-again",
    }),
    (error) => assertDomainError(error, "CancellationAlreadyCancelledError"),
  );
  await assert.rejects(
    environment.commands.cancelMovement({ ...dto, reason: "changed reason" }),
    (error) => assertDomainError(error, "IdempotencyKeyConflictError"),
  );
});

test("cancelMovement cancels a payment and returns zero availability", async () => {
  const environment = createEnvironment();
  const payment = await environment.commands.registerPayment(
    movementDto({
      amount: moneyDto("50.00", UYU),
      idempotencyKey: "payment-to-cancel",
    }),
  );
  const created = await environment.commands.cancelMovement(
    cancellationDto({
      targetKind: "payment",
      targetId: payment.payment.id,
      reason: "duplicate entry",
      idempotencyKey: "cancel-payment",
    }),
  );
  assert.equal(created.cancellation.targetKind, "payment");
  assert.deepEqual(created.cancellation.amount, moneyDto("50.00", UYU));

  const availability = await environment.queries.movementAvailability({ kind: "payment" });
  assert.deepEqual(availability[0].availableAmount, moneyDto("0.00", UYU));
  assert.equal(availability[0].isAdvance, false);
  assert.equal(availability[0].state, "cancelled");
});

test("recordAllocation enforces the obligation balance across sources", async () => {
  const environment = createEnvironment();
  const amount = moneyDto("100.00", UYU);
  const obligation = obligationDto({ id: "shared-obligation", obligationAmount: amount });
  const a = await environment.commands.registerPayment(
    movementDto({ amount, idempotencyKey: "cross-p1" }),
  );
  const b = await environment.commands.registerPayment(
    movementDto({ amount, idempotencyKey: "cross-p2" }),
  );
  await environment.commands.recordAllocation(
    allocationDto({
      paymentId: a.payment.id,
      amount: moneyDto("60.00", UYU),
      obligation,
      idempotencyKey: "cross-a1",
    }),
  );
  const over = allocationDto({
    paymentId: b.payment.id,
    amount: moneyDto("60.00", UYU),
    obligation,
    idempotencyKey: "cross-a2",
  });
  await assert.rejects(environment.commands.recordAllocation(over), (error) =>
    assertDomainError(error, "AllocationExceedsObligationBalanceError"),
  );
  assert.deepEqual(
    (
      await environment.queries.derivedBalance({
        obligationId: obligation.id,
        obligationAmount: amount,
      })
    ).balance,
    moneyDto("40.00", UYU),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 3);
  const retry = await environment.commands.recordAllocation({
    ...over,
    amount: moneyDto("40.00", UYU),
  });
  assert.equal(retry.status, "created");
});

test("recordAllocation replays by durable idempotency key and rejects a changed payload", async () => {
  const environment = createEnvironment();
  const payment = await environment.commands.registerPayment(
    movementDto({
      amount: moneyDto("100.00", UYU),
      idempotencyKey: "durable-payment",
    }),
  );
  const obligation = {
    id: "obligation-durable",
    partyId: "party-1",
    direction: "payable",
    obligationAmount: Money.fromJSON(moneyDto("100.00", UYU)),
  };
  await environment.unitOfWork.run(environment.scope, async (tx) => {
    const source = await tx.payments.findById(new PaymentId(payment.payment.id));
    assert.ok(source);
    const inserted = await tx.allocations.insert(
      new Allocation(
        {
          id: "pre-inserted-allocation",
          idempotencyKey: "durable-allocation-key",
          paymentId: payment.payment.id,
          date: "2026-01-16",
          amount: Money.fromJSON(moneyDto("10.00", UYU)),
          obligation,
        },
        { payment: source },
      ),
    );
    assert.equal(inserted.status, "inserted");
  });

  const dto = allocationDto({
    paymentId: payment.payment.id,
    date: "2026-01-16",
    amount: moneyDto("10.00", UYU),
    obligation: obligationDto({
      id: "obligation-durable",
      obligationAmount: moneyDto("100.00", UYU),
    }),
    idempotencyKey: "durable-allocation-key",
  });
  const replay = await environment.commands.recordAllocation(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.allocation.id, "pre-inserted-allocation");
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
  const allocationsAfterReplay = await environment.unitOfWork.runRead(environment.scope, (tx) =>
    tx.allocations.list(),
  );
  assert.equal(allocationsAfterReplay.length, 1);

  await environment.unitOfWork.run(environment.scope, async (tx) => {
    const source = await tx.payments.findById(new PaymentId(payment.payment.id));
    assert.ok(source);
    const inserted = await tx.allocations.insert(
      new Allocation(
        {
          id: "pre-inserted-conflict",
          idempotencyKey: "durable-conflict-key",
          paymentId: payment.payment.id,
          date: "2026-01-16",
          amount: Money.fromJSON(moneyDto("10.00", UYU)),
          obligation,
        },
        { payment: source },
      ),
    );
    assert.equal(inserted.status, "inserted");
  });
  await assert.rejects(
    environment.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        date: "2026-01-16",
        amount: moneyDto("20.00", UYU),
        obligation: obligationDto({
          id: "obligation-durable",
          obligationAmount: moneyDto("100.00", UYU),
        }),
        idempotencyKey: "durable-conflict-key",
      }),
    ),
    (error) => assertDomainError(error, "IdempotencyKeyConflictError"),
  );
  const allocationsAfterConflict = await environment.unitOfWork.runRead(environment.scope, (tx) =>
    tx.allocations.list(),
  );
  assert.equal(allocationsAfterConflict.length, 2);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});

test("recordAllocation rejects changed obligation metadata on durable key replay", async () => {
  const environment = createEnvironment();
  const payment = await environment.commands.registerPayment(
    movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "meta-payment" }),
  );
  const baseObligation = {
    id: "obligation-meta",
    partyId: "party-1",
    direction: "payable",
    obligationAmount: Money.fromJSON(moneyDto("100.00", UYU)),
    noteId: "note-1",
  };
  await environment.unitOfWork.run(environment.scope, async (tx) => {
    const source = await tx.payments.findById(new PaymentId(payment.payment.id));
    assert.ok(source);
    const inserted = await tx.allocations.insert(
      new Allocation(
        {
          id: "meta-allocation",
          idempotencyKey: "meta-allocation-key",
          paymentId: payment.payment.id,
          date: "2026-01-16",
          amount: Money.fromJSON(moneyDto("10.00", UYU)),
          obligation: baseObligation,
        },
        { payment: source },
      ),
    );
    assert.equal(inserted.status, "inserted");
  });

  await assert.rejects(
    environment.commands.recordAllocation(
      allocationDto({
        paymentId: payment.payment.id,
        date: "2026-01-16",
        amount: moneyDto("10.00", UYU),
        obligation: obligationDto({
          id: "obligation-meta",
          obligationAmount: moneyDto("100.00", UYU),
          noteId: "note-2",
        }),
        idempotencyKey: "meta-allocation-key",
      }),
    ),
    (error) => assertDomainError(error, "IdempotencyKeyConflictError"),
  );
  const allocations = await environment.unitOfWork.runRead(environment.scope, (tx) =>
    tx.allocations.list(),
  );
  assert.equal(allocations.length, 1);
});

test("recordAllocation rejects both direction inversions without persisting allocations", async () => {
  const env = createEnvironment();
  const amount = moneyDto("100.00", UYU);
  const payment = await env.commands.registerPayment(
    movementDto({ amount, idempotencyKey: "direction-payment" }),
  );
  const receipt = await env.commands.registerReceipt(
    movementDto({ amount, idempotencyKey: "direction-receipt" }),
  );

  for (const dto of [
    allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("1.00", UYU),
      obligation: obligationDto({ direction: "receivable", obligationAmount: amount }),
      idempotencyKey: "direction-payment-allocation",
    }),
    allocationDto({
      receiptId: receipt.receipt.id,
      amount: moneyDto("1.00", UYU),
      obligation: obligationDto({ direction: "payable", obligationAmount: amount }),
      idempotencyKey: "direction-receipt-allocation",
    }),
  ]) {
    await assert.rejects(env.commands.recordAllocation(dto), (error) =>
      assertDomainError(error, "AllocationDirectionMismatchError"),
    );
  }

  const allocations = await env.unitOfWork.runRead(env.scope, (tx) => tx.allocations.list());
  assert.equal(allocations.length, 0);
  assert.equal(env.store.listOutboxMessages(env.scope).length, 2);
});
