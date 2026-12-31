import test from "node:test";
import assert from "node:assert/strict";

import { Allocation, AllocationError, AllocationId, DomainError } from "../../dist/index.js";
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

test("allocation: partial allocations reduce payment availability exactly", () => {
  const payment = makePayment({ amount: amount("100.00", USD), currency: USD });
  const obligation = makeObligation({ obligationAmount: amount("80.00", USD) });
  const first = new Allocation(
    {
      id: "allocation-1",
      idempotencyKey: "allocation-1-key",
      paymentId: payment.id.value,
      date: "2026-01-16",
      amount: amount("40.00", USD),
      obligation,
    },
    { payment },
  );
  const second = new Allocation(
    {
      id: "allocation-2",
      idempotencyKey: "allocation-2-key",
      paymentId: payment.id.value,
      date: "2026-01-17",
      amount: amount("25.00", USD),
      obligation,
    },
    { payment, allocations: [first] },
  );

  assert.ok(first.id instanceof AllocationId);
  assert.equal(first.sourceKind, "payment");
  assert.equal(first.paymentId.value, payment.id.value);
  assert.equal(first.receiptId, null);
  assert.equal(first.amount.toDecimal(), "40.00");
  assert.equal(first.appliedAmount.toDecimal(), "40.00");
  assert.equal(first.exchangeRate, null);
  assert.equal(first.obligation.id, "obligation-1");
  assert.equal(first.obligation.documentId, "invoice-1");
  assert.equal(first.obligation.dueDate, "2026-02-01");
  assert.equal(payment.availableAmount([first]).toDecimal(), "60.00");
  assert.equal(payment.availableAmount([first, second]).toDecimal(), "35.00");
  assert.equal(payment.isAdvance([first, second]), false);
  assert.ok(Object.isFrozen(first));
  assert.throws(() => {
    first.appliedAmount = amount("1.00", USD);
  }, TypeError);
});

test("allocation: rejects over-allocation beyond payment availability without changing state", () => {
  const payment = makePayment({ amount: amount("100.00", USD), currency: USD });
  const obligation = makeObligation({ obligationAmount: amount("100.00", USD) });
  const first = new Allocation(
    {
      id: "allocation-1",
      idempotencyKey: "allocation-1-key",
      paymentId: payment.id.value,
      date: "2026-01-16",
      amount: amount("70.00", USD),
      obligation,
    },
    { payment },
  );
  const existing = [first];

  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-2",
          idempotencyKey: "allocation-2-key",
          paymentId: payment.id.value,
          date: "2026-01-17",
          amount: amount("40.00", USD),
          obligation,
        },
        { payment, allocations: existing },
      ),
    "AllocationExceedsPaymentAvailabilityError",
    AllocationError,
  );
  assert.equal(existing.length, 1);
  assert.equal(payment.availableAmount(existing).toDecimal(), "30.00");
});

test("allocation: rejects over-allocation beyond the obligation amount", () => {
  const payment = makePayment({ amount: amount("100.00", USD), currency: USD });
  const obligation = makeObligation({ obligationAmount: amount("25.00", USD) });

  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-1",
          idempotencyKey: "allocation-1-key",
          paymentId: payment.id.value,
          date: "2026-01-16",
          amount: amount("30.00", USD),
          obligation,
        },
        { payment },
      ),
    "AllocationExceedsObligationBalanceError",
    AllocationError,
  );

  const exact = new Allocation(
    {
      id: "allocation-exact",
      idempotencyKey: "allocation-exact-key",
      paymentId: payment.id.value,
      date: "2026-01-16",
      amount: amount("25.00", USD),
      obligation,
    },
    { payment },
  );
  assert.equal(exact.appliedAmount.toDecimal(), "25.00");
});

test("allocation: rejects another counterparty and mismatched payment currency", () => {
  const payment = makePayment({ amount: amount("100.00", USD), currency: USD });

  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-1",
          idempotencyKey: "allocation-1-key",
          paymentId: payment.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation: makeObligation({
            partyId: "party-2",
            obligationAmount: amount("50.00", USD),
          }),
        },
        { payment },
      ),
    "AllocationPartyMismatchError",
    AllocationError,
  );
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-1",
          idempotencyKey: "allocation-1-key",
          paymentId: payment.id.value,
          date: "2026-01-16",
          amount: amount("10.00", UYU),
          obligation: makeObligation({ obligationAmount: amount("50.00", USD) }),
        },
        { payment },
      ),
    "AllocationPaymentCurrencyMismatchError",
    AllocationError,
  );
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-1",
          idempotencyKey: "allocation-1-key",
          paymentId: "other-payment",
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation: makeObligation({ obligationAmount: amount("50.00", USD) }),
        },
        { payment },
      ),
    "AllocationPaymentIdMismatchError",
    AllocationError,
  );
});

test("allocation: foreign currency converts once and freezes the rate on the record", () => {
  const payment = makePayment({ amount: amount("10.00", USD), currency: USD });
  const obligation = makeObligation({
    obligationAmount: amount("500.00", UYU),
  });
  const frozenRate = rate(USD, UYU, "40.5");
  const allocation = new Allocation(
    {
      id: "allocation-fx-1",
      idempotencyKey: "allocation-fx-1-key",
      paymentId: payment.id.value,
      date: "2026-01-16",
      amount: amount("10.00", USD),
      obligation,
      exchangeRate: frozenRate,
    },
    { payment },
  );

  assert.equal(allocation.amount.toDecimal(), "10.00");
  assert.equal(allocation.amount.currency.code, "USD");
  assert.equal(allocation.appliedAmount.toDecimal(), "405.00");
  assert.equal(allocation.appliedAmount.currency.code, "UYU");
  assert.ok(allocation.exchangeRate.equals(frozenRate));
  assert.equal(allocation.exchangeRate.factor.toDecimal(), "40.5");
  assert.equal(payment.availableAmount([allocation]).toDecimal(), "0.00");

  void rate(USD, UYU, "50");
  assert.equal(allocation.appliedAmount.toDecimal(), "405.00");
  assert.equal(allocation.exchangeRate.factor.toDecimal(), "40.5");
});

test("allocation: cross-currency requires a matching rate and checks converted obligation balance", () => {
  const payment = makePayment({ amount: amount("10.00", USD), currency: USD });
  const obligation = makeObligation({ obligationAmount: amount("500.00", UYU) });

  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-fx-missing",
          idempotencyKey: "allocation-fx-missing-key",
          paymentId: payment.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation,
        },
        { payment },
      ),
    "AllocationMissingExchangeRateError",
    AllocationError,
  );
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-fx-direction",
          idempotencyKey: "allocation-fx-direction-key",
          paymentId: payment.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation,
          exchangeRate: rate(UYU, USD, "0.025"),
        },
        { payment },
      ),
    "AllocationExchangeRateMismatchError",
    AllocationError,
  );
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-fx-over",
          idempotencyKey: "allocation-fx-over-key",
          paymentId: payment.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation: makeObligation({ obligationAmount: amount("400.00", UYU) }),
          exchangeRate: rate(USD, UYU, "40.5"),
        },
        { payment },
      ),
    "AllocationExceedsObligationBalanceError",
    AllocationError,
  );
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-same-with-rate",
          idempotencyKey: "allocation-same-with-rate-key",
          paymentId: payment.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation: makeObligation({ obligationAmount: amount("500.00", USD) }),
          exchangeRate: rate(USD, UYU, "40.5"),
        },
        { payment },
      ),
    "AllocationUnexpectedExchangeRateError",
    AllocationError,
  );
  assert.ok(new AllocationError("x", "X") instanceof DomainError);
});

test("allocation: rejects allocations that cumulatively exceed the obligation balance", () => {
  const payment = makePayment({ amount: amount("100.00", USD), currency: USD });
  const other = makePayment({
    id: "payment-2",
    idempotencyKey: "payment-key-2",
    amount: amount("100.00", USD),
    currency: USD,
  });
  const obligation = makeObligation({ obligationAmount: amount("80.00", USD) });
  const first = new Allocation(
    {
      id: "allocation-1",
      idempotencyKey: "allocation-1-key",
      paymentId: payment.id.value,
      date: "2026-01-16",
      amount: amount("50.00", USD),
      obligation,
    },
    { payment },
  );
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-2",
          idempotencyKey: "allocation-2-key",
          paymentId: other.id.value,
          date: "2026-01-17",
          amount: amount("40.00", USD),
          obligation,
        },
        { payment: other, allocations: [first] },
      ),
    "AllocationExceedsObligationBalanceError",
    AllocationError,
  );
});

test("allocation: rejects source and obligation direction mismatches", () => {
  const payment = makePayment({ amount: amount("100.00", USD), currency: USD });
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-payment-receivable",
          idempotencyKey: "allocation-payment-receivable-key",
          paymentId: payment.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation: makeObligation({
            direction: "receivable",
            obligationAmount: amount("100.00", USD),
          }),
        },
        { payment },
      ),
    "AllocationDirectionMismatchError",
    AllocationError,
  );

  const receipt = makeReceipt({ amount: amount("100.00", USD), currency: USD });
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-receipt-payable",
          idempotencyKey: "allocation-receipt-payable-key",
          receiptId: receipt.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation: makeObligation({
            direction: "payable",
            obligationAmount: amount("100.00", USD),
          }),
        },
        { receipt },
      ),
    "AllocationDirectionMismatchError",
    AllocationError,
  );
});

test("allocation: validates obligation direction, obligation amount and idempotency key", () => {
  assertDomainError(
    () => makeObligation({ direction: "sideways" }),
    "InvalidObligationDirectionError",
    AllocationError,
  );
  assertDomainError(
    () => makeObligation({ obligationAmount: amount("-1.00") }),
    "InvalidObligationAmountError",
    AllocationError,
  );
  const payment = makePayment({ amount: amount("100.00", USD), currency: USD });
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "allocation-invalid-key",
          idempotencyKey: " ",
          paymentId: payment.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation: makeObligation({ obligationAmount: amount("100.00", USD) }),
        },
        { payment },
      ),
    "InvalidAllocationIdempotencyKeyError",
    AllocationError,
  );
});
