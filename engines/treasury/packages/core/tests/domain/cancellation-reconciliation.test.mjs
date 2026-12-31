import test from "node:test";
import assert from "node:assert/strict";

import {
  Allocation,
  AllocationError,
  Cancellation,
  CancellationError,
  CancellationId,
  CANCELLATION_TARGET_KINDS,
  DomainError,
  Reconciliation,
  ReconciliationError,
  ReconciliationId,
  ReconciliationRules,
  RECONCILIATION_TARGET_KINDS,
} from "../../dist/index.js";
import {
  USD,
  amount,
  assertDomainError,
  makeObligation,
  makePayment,
} from "../support/fixtures.mjs";

test("cancellation: reversing an allocation with a reason restores payment availability", () => {
  const payment = makePayment({ amount: amount("100.00", USD), currency: USD });
  const allocation = new Allocation(
    {
      id: "allocation-1",
      idempotencyKey: "allocation-1-key",
      paymentId: payment.id.value,
      date: "2026-01-16",
      amount: amount("60.00", USD),
      obligation: makeObligation({ obligationAmount: amount("80.00", USD) }),
    },
    { payment },
  );
  const cancellation = new Cancellation({
    id: "cancellation-1",
    targetKind: "allocation",
    targetId: allocation.id.value,
    reason: "wrong obligation",
    date: "2026-01-18",
    amount: amount("60.00", USD),
  });

  assert.deepEqual([...CANCELLATION_TARGET_KINDS], ["payment", "receipt", "allocation"]);
  assert.ok(cancellation.id instanceof CancellationId);
  assert.equal(cancellation.reason, "wrong obligation");
  assert.ok(Object.isFrozen(cancellation));
  assert.equal(payment.availableAmount([allocation]).toDecimal(), "40.00");
  assert.equal(payment.availableAmount([allocation], [cancellation]).toDecimal(), "100.00");
});

test("cancellation: cancelling the same target twice and cancelling a payment block allocation", () => {
  const payment = makePayment({ amount: amount("100.00", USD), currency: USD });
  const first = new Cancellation({
    id: "cancellation-1",
    targetKind: "payment",
    targetId: payment.id.value,
    reason: "duplicate entry",
    date: "2026-01-18",
    amount: amount("100.00", USD),
  });

  assertDomainError(
    () =>
      new Cancellation(
        {
          id: "cancellation-2",
          targetKind: "payment",
          targetId: payment.id.value,
          reason: "second attempt",
          date: "2026-01-19",
          amount: amount("100.00", USD),
        },
        [first],
      ),
    "CancellationAlreadyCancelledError",
    CancellationError,
  );
  assert.equal(payment.availableAmount([], [first]).toDecimal(), "0.00");
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-1",
          idempotencyKey: "allocation-1-key",
          paymentId: payment.id.value,
          date: "2026-01-19",
          amount: amount("10.00", USD),
          obligation: makeObligation({ obligationAmount: amount("80.00", USD) }),
        },
        { payment, cancellations: [first] },
      ),
    "AllocationPaymentCancelledError",
    AllocationError,
  );
});

test("cancellation: rejects invalid identity, target, reason, date and amount", () => {
  const base = {
    id: "cancellation-1",
    targetKind: "payment",
    targetId: "payment-1",
    reason: "duplicate entry",
    date: "2026-01-18",
    amount: amount("10.00", USD),
  };

  assertDomainError(
    () => new Cancellation({ ...base, id: " " }),
    "InvalidCancellationIdError",
    CancellationError,
  );
  assertDomainError(
    () => new Cancellation({ ...base, targetKind: "account" }),
    "InvalidCancellationTargetKindError",
    CancellationError,
  );
  assertDomainError(
    () => new Cancellation({ ...base, targetId: " " }),
    "InvalidCancellationTargetIdError",
    CancellationError,
  );
  assertDomainError(
    () => new Cancellation({ ...base, reason: " " }),
    "InvalidCancellationReasonError",
    CancellationError,
  );
  assertDomainError(
    () => new Cancellation({ ...base, date: "2026-13-01" }),
    "InvalidCancellationDateError",
    CancellationError,
  );
  assertDomainError(
    () => new Cancellation({ ...base, amount: amount("0.00", USD) }),
    "InvalidCancellationAmountError",
    CancellationError,
  );
  assert.ok(new CancellationError("x", "X") instanceof DomainError);
});

test("reconciliation: manual per-movement record with optional statement reference", () => {
  const payment = makePayment();
  const reconciliation = new Reconciliation({
    id: "reconciliation-1",
    targetKind: "payment",
    targetId: payment.id.value,
    date: "2026-01-20",
    statementReference: "statement-1",
  });
  const withoutReference = new Reconciliation({
    id: "reconciliation-2",
    targetKind: "receipt",
    targetId: "receipt-1",
    date: "2026-01-20",
  });

  assert.deepEqual([...RECONCILIATION_TARGET_KINDS], ["payment", "receipt"]);
  assert.ok(reconciliation.id instanceof ReconciliationId);
  assert.equal(reconciliation.statementReference, "statement-1");
  assert.equal(withoutReference.statementReference, null);
  assert.ok(Object.isFrozen(reconciliation));
  assert.equal(
    ReconciliationRules.isReconciled([reconciliation], "payment", payment.id.value),
    true,
  );
  assert.equal(ReconciliationRules.isReconciled([reconciliation], "payment", "other"), false);
  assert.equal(
    ReconciliationRules.isReconciled([reconciliation], "receipt", payment.id.value),
    false,
  );

  assertDomainError(
    () =>
      new Reconciliation(
        {
          id: "reconciliation-3",
          targetKind: "payment",
          targetId: payment.id.value,
          date: "2026-01-21",
        },
        [reconciliation],
      ),
    "ReconciliationAlreadyReconciledError",
    ReconciliationError,
  );
});

test("reconciliation: rejects invalid identity, target, date and statement reference", () => {
  const base = {
    id: "reconciliation-1",
    targetKind: "payment",
    targetId: "payment-1",
    date: "2026-01-20",
  };

  assertDomainError(
    () => new Reconciliation({ ...base, id: " " }),
    "InvalidReconciliationIdError",
    ReconciliationError,
  );
  assertDomainError(
    () => new Reconciliation({ ...base, targetKind: "allocation" }),
    "InvalidReconciliationTargetKindError",
    ReconciliationError,
  );
  assertDomainError(
    () => new Reconciliation({ ...base, targetId: " " }),
    "InvalidReconciliationTargetIdError",
    ReconciliationError,
  );
  assertDomainError(
    () => new Reconciliation({ ...base, date: "not-a-date" }),
    "InvalidReconciliationDateError",
    ReconciliationError,
  );
  assertDomainError(
    () => new Reconciliation({ ...base, statementReference: " " }),
    "InvalidReconciliationStatementReferenceError",
    ReconciliationError,
  );
  assert.ok(new ReconciliationError("x", "X") instanceof DomainError);
});
