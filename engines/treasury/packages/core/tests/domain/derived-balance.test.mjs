import test from "node:test";
import assert from "node:assert/strict";

import {
  Allocation,
  Cancellation,
  DerivedBalance,
  DerivedBalanceError,
  DomainError,
} from "../../dist/index.js";
import {
  USD,
  UYU,
  amount,
  assertDomainError,
  makeObligation,
  makePayment,
  makeReceipt,
  rate,
} from "../support/fixtures.mjs";

test("derived balance: reconciles obligations minus notes and active allocations", () => {
  const payment = makePayment({ amount: amount("1000.00"), currency: UYU });
  const obligation = makeObligation({
    id: "obligation-1",
    obligationAmount: amount("1000.00"),
  });
  const otherObligation = makeObligation({
    id: "obligation-2",
    obligationAmount: amount("500.00"),
  });
  const a1 = new Allocation(
    {
      id: "allocation-1",
      idempotencyKey: "allocation-1-key",
      paymentId: payment.id.value,
      date: "2026-01-16",
      amount: amount("200.00"),
      obligation,
    },
    { payment },
  );
  const a2 = new Allocation(
    {
      id: "allocation-2",
      idempotencyKey: "allocation-2-key",
      paymentId: payment.id.value,
      date: "2026-01-17",
      amount: amount("150.00"),
      obligation,
    },
    { payment, allocations: [a1] },
  );
  const a3 = new Allocation(
    {
      id: "allocation-3",
      idempotencyKey: "allocation-3-key",
      paymentId: payment.id.value,
      date: "2026-01-18",
      amount: amount("400.00"),
      obligation: otherObligation,
    },
    { payment, allocations: [a1, a2] },
  );
  const a4 = new Allocation(
    {
      id: "allocation-4",
      idempotencyKey: "allocation-4-key",
      paymentId: payment.id.value,
      date: "2026-01-18",
      amount: amount("50.00"),
      obligation,
    },
    { payment, allocations: [a1, a2, a3] },
  );
  const cancellation = new Cancellation({
    id: "cancellation-1",
    targetKind: "allocation",
    targetId: a4.id.value,
    reason: "duplicate allocation",
    date: "2026-01-19",
    amount: amount("50.00"),
  });

  const balance = DerivedBalance.compute({
    obligationId: "obligation-1",
    obligationAmount: amount("1000.00"),
    noteAmounts: [amount("100.00"), amount("50.00")],
    allocations: [a1, a2, a3, a4],
    cancellations: [cancellation],
  });

  assert.equal(balance.toDecimal(), "500.00");
  assert.equal(balance.currency.code, "UYU");
});

test("derived balance: foreign-currency allocations subtract their frozen applied amount", () => {
  const payment = makePayment({ amount: amount("10.00", USD), currency: USD });
  const obligation = makeObligation({
    id: "obligation-fx",
    obligationAmount: amount("1000.00"),
  });
  const allocation = new Allocation(
    {
      id: "allocation-fx",
      idempotencyKey: "allocation-fx-key",
      paymentId: payment.id.value,
      date: "2026-01-16",
      amount: amount("10.00", USD),
      obligation,
      exchangeRate: rate(USD, UYU, "40.5"),
    },
    { payment },
  );

  const balance = DerivedBalance.compute({
    obligationId: "obligation-fx",
    obligationAmount: amount("1000.00"),
    noteAmounts: [amount("100.00")],
    allocations: [allocation],
  });

  assert.equal(balance.toDecimal(), "495.00");
});

test("derived balance: receipt allocations subtract their applied amount", () => {
  const receipt = makeReceipt({ amount: amount("1000.00"), currency: UYU });
  const obligation = makeObligation({
    id: "obligation-receipt",
    direction: "receivable",
    obligationAmount: amount("1000.00"),
  });
  const allocation = new Allocation(
    {
      id: "receipt-allocation-1",
      idempotencyKey: "receipt-allocation-1-key",
      receiptId: receipt.id.value,
      date: "2026-01-16",
      amount: amount("300.00"),
      obligation,
    },
    { receipt },
  );

  const balance = DerivedBalance.compute({
    obligationId: "obligation-receipt",
    obligationAmount: amount("1000.00"),
    noteAmounts: [amount("100.00")],
    allocations: [allocation],
  });

  assert.equal(balance.toDecimal(), "600.00");
});

test("derived balance: rejects negative results, currency mismatches and invalid input", () => {
  assertDomainError(
    () =>
      DerivedBalance.compute({
        obligationId: "obligation-1",
        obligationAmount: amount("100.00"),
        noteAmounts: [amount("120.00")],
      }),
    "DerivedBalanceNegativeBalanceError",
    DerivedBalanceError,
  );
  assertDomainError(
    () =>
      DerivedBalance.compute({
        obligationId: "obligation-1",
        obligationAmount: amount("100.00"),
        noteAmounts: [amount("10.00", USD)],
      }),
    "DerivedBalanceCurrencyMismatchError",
    DerivedBalanceError,
  );
  assertDomainError(
    () =>
      DerivedBalance.compute({
        obligationId: " ",
        obligationAmount: amount("100.00"),
      }),
    "InvalidDerivedBalanceObligationIdError",
    DerivedBalanceError,
  );
  assertDomainError(
    () =>
      DerivedBalance.compute({
        obligationId: "obligation-1",
        obligationAmount: amount("-1.00"),
      }),
    "InvalidDerivedBalanceObligationAmountError",
    DerivedBalanceError,
  );
  assert.ok(new DerivedBalanceError("x", "X") instanceof DomainError);
});

test("derived balance: an allocation whose source payment is cancelled is not subtracted", () => {
  const payment = makePayment({ amount: amount("1000.00"), currency: UYU });
  const obligation = makeObligation({ id: "obligation-1", obligationAmount: amount("1000.00") });
  const allocation = new Allocation(
    {
      id: "allocation-1",
      idempotencyKey: "allocation-1-key",
      paymentId: payment.id.value,
      date: "2026-01-16",
      amount: amount("200.00"),
      obligation,
    },
    { payment },
  );
  const paymentCancellation = new Cancellation({
    id: "cancellation-1",
    targetKind: "payment",
    targetId: payment.id.value,
    reason: "duplicate payment",
    date: "2026-01-17",
    amount: amount("1000.00"),
  });
  const query = (cancellations) =>
    DerivedBalance.compute({
      obligationId: "obligation-1",
      obligationAmount: amount("1000.00"),
      allocations: [allocation],
      cancellations,
    }).toDecimal();
  assert.equal(query(undefined), "800.00");
  assert.equal(query([paymentCancellation]), "1000.00");
});
