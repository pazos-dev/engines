import test from "node:test";
import assert from "node:assert/strict";

import {
  ALLOCATION_SOURCE_KINDS,
  Allocation,
  AllocationError,
  Cancellation,
} from "../../dist/index.js";
import {
  USD,
  UYU,
  amount,
  assertDomainError,
  makeObligation,
  makeReceipt,
  rate,
} from "../support/fixtures.mjs";

test("receipt allocation: partial allocations reduce receipt availability exactly", () => {
  const receipt = makeReceipt({ amount: amount("100.00", USD), currency: USD });
  const obligation = makeObligation({
    direction: "receivable",
    obligationAmount: amount("80.00", USD),
  });
  const first = new Allocation(
    {
      id: "receipt-allocation-1",
      idempotencyKey: "receipt-allocation-1-key",
      receiptId: receipt.id.value,
      date: "2026-01-16",
      amount: amount("40.00", USD),
      obligation,
    },
    { receipt },
  );
  const second = new Allocation(
    {
      id: "receipt-allocation-2",
      idempotencyKey: "receipt-allocation-2-key",
      receiptId: receipt.id.value,
      date: "2026-01-17",
      amount: amount("25.00", USD),
      obligation,
    },
    { receipt, allocations: [first] },
  );

  assert.deepEqual([...ALLOCATION_SOURCE_KINDS], ["payment", "receipt"]);
  assert.equal(first.sourceKind, "receipt");
  assert.equal(first.receiptId.value, receipt.id.value);
  assert.equal(first.paymentId, null);
  assert.equal(first.amount.toDecimal(), "40.00");
  assert.equal(first.appliedAmount.toDecimal(), "40.00");
  assert.equal(first.exchangeRate, null);
  assert.equal(receipt.availableAmount([first]).toDecimal(), "60.00");
  assert.equal(receipt.availableAmount([first, second]).toDecimal(), "35.00");
  assert.equal(receipt.isAdvance(), true);
  assert.equal(receipt.isAdvance([first]), false);
  assert.ok(Object.isFrozen(first));
});

test("receipt allocation: a full allocation consumes all receipt availability", () => {
  const receipt = makeReceipt({ amount: amount("100.00", USD), currency: USD });
  const obligation = makeObligation({
    direction: "receivable",
    obligationAmount: amount("100.00", USD),
  });
  const allocation = new Allocation(
    {
      id: "receipt-allocation-full",
      idempotencyKey: "receipt-allocation-full-key",
      receiptId: receipt.id.value,
      date: "2026-01-16",
      amount: amount("100.00", USD),
      obligation,
    },
    { receipt },
  );

  assert.equal(allocation.appliedAmount.toDecimal(), "100.00");
  assert.equal(receipt.availableAmount([allocation]).toDecimal(), "0.00");
  assert.equal(receipt.isAdvance([allocation]), false);
});

test("receipt allocation: rejects over-allocation beyond receipt availability without changing state", () => {
  const receipt = makeReceipt({ amount: amount("100.00", USD), currency: USD });
  const obligation = makeObligation({
    direction: "receivable",
    obligationAmount: amount("100.00", USD),
  });
  const first = new Allocation(
    {
      id: "receipt-allocation-1",
      idempotencyKey: "receipt-allocation-1-key",
      receiptId: receipt.id.value,
      date: "2026-01-16",
      amount: amount("70.00", USD),
      obligation,
    },
    { receipt },
  );
  const existing = [first];

  assertDomainError(
    () =>
      new Allocation(
        {
          id: "receipt-allocation-2",
          idempotencyKey: "receipt-allocation-2-key",
          receiptId: receipt.id.value,
          date: "2026-01-17",
          amount: amount("40.00", USD),
          obligation,
        },
        { receipt, allocations: existing },
      ),
    "AllocationExceedsReceiptAvailabilityError",
    AllocationError,
  );
  assert.equal(existing.length, 1);
  assert.equal(receipt.availableAmount(existing).toDecimal(), "30.00");
});

test("receipt allocation: rejects over-allocation beyond the obligation amount", () => {
  const receipt = makeReceipt({ amount: amount("100.00", USD), currency: USD });
  const obligation = makeObligation({
    direction: "receivable",
    obligationAmount: amount("25.00", USD),
  });

  assertDomainError(
    () =>
      new Allocation(
        {
          id: "receipt-allocation-1",
          idempotencyKey: "receipt-allocation-1-key",
          receiptId: receipt.id.value,
          date: "2026-01-16",
          amount: amount("30.00", USD),
          obligation,
        },
        { receipt },
      ),
    "AllocationExceedsObligationBalanceError",
    AllocationError,
  );

  const exact = new Allocation(
    {
      id: "receipt-allocation-exact",
      idempotencyKey: "receipt-allocation-exact-key",
      receiptId: receipt.id.value,
      date: "2026-01-16",
      amount: amount("25.00", USD),
      obligation,
    },
    { receipt },
  );
  assert.equal(exact.appliedAmount.toDecimal(), "25.00");
});

test("receipt allocation: cancelled receipt blocks allocation and allocation cancellation restores availability", () => {
  const receipt = makeReceipt({ amount: amount("100.00", USD), currency: USD });
  const obligation = makeObligation({
    direction: "receivable",
    obligationAmount: amount("80.00", USD),
  });
  const allocation = new Allocation(
    {
      id: "receipt-allocation-1",
      idempotencyKey: "receipt-allocation-1-key",
      receiptId: receipt.id.value,
      date: "2026-01-16",
      amount: amount("60.00", USD),
      obligation,
    },
    { receipt },
  );
  const allocationCancellation = new Cancellation({
    id: "receipt-allocation-cancellation",
    targetKind: "allocation",
    targetId: allocation.id.value,
    reason: "wrong obligation",
    date: "2026-01-18",
    amount: amount("60.00", USD),
  });

  assert.equal(receipt.availableAmount([allocation]).toDecimal(), "40.00");
  assert.equal(
    receipt.availableAmount([allocation], [allocationCancellation]).toDecimal(),
    "100.00",
  );

  const receiptCancellation = new Cancellation({
    id: "receipt-cancellation",
    targetKind: "receipt",
    targetId: receipt.id.value,
    reason: "duplicate entry",
    date: "2026-01-19",
    amount: amount("100.00", USD),
  });
  assert.equal(receipt.isCancelled([receiptCancellation]), true);
  assert.equal(receipt.availableAmount([], [receiptCancellation]).toDecimal(), "0.00");
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "receipt-allocation-cancelled",
          idempotencyKey: "receipt-allocation-cancelled-key",
          receiptId: receipt.id.value,
          date: "2026-01-19",
          amount: amount("10.00", USD),
          obligation,
        },
        { receipt, cancellations: [receiptCancellation] },
      ),
    "AllocationReceiptCancelledError",
    AllocationError,
  );
});

test("receipt allocation: foreign currency converts once and freezes the rate", () => {
  const receipt = makeReceipt({ amount: amount("10.00", USD), currency: USD });
  const obligation = makeObligation({
    direction: "receivable",
    obligationAmount: amount("500.00", UYU),
  });
  const frozenRate = rate(USD, UYU, "40.5");
  const allocation = new Allocation(
    {
      id: "receipt-allocation-fx",
      idempotencyKey: "receipt-allocation-fx-key",
      receiptId: receipt.id.value,
      date: "2026-01-16",
      amount: amount("10.00", USD),
      obligation,
      exchangeRate: frozenRate,
    },
    { receipt },
  );

  assert.equal(allocation.amount.toDecimal(), "10.00");
  assert.equal(allocation.appliedAmount.toDecimal(), "405.00");
  assert.equal(allocation.appliedAmount.currency.code, "UYU");
  assert.ok(allocation.exchangeRate.equals(frozenRate));
  assert.equal(receipt.availableAmount([allocation]).toDecimal(), "0.00");

  void rate(USD, UYU, "50");
  assert.equal(allocation.appliedAmount.toDecimal(), "405.00");
  assert.equal(allocation.exchangeRate.factor.toDecimal(), "40.5");

  assertDomainError(
    () =>
      new Allocation(
        {
          id: "receipt-allocation-fx-missing",
          idempotencyKey: "receipt-allocation-fx-missing-key",
          receiptId: receipt.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation,
        },
        { receipt },
      ),
    "AllocationMissingExchangeRateError",
    AllocationError,
  );
});

test("receipt allocation: rejects another counterparty and mismatched receipt currency", () => {
  const receipt = makeReceipt({ amount: amount("100.00", USD), currency: USD });

  assertDomainError(
    () =>
      new Allocation(
        {
          id: "receipt-allocation-1",
          idempotencyKey: "receipt-allocation-1-key",
          receiptId: receipt.id.value,
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation: makeObligation({
            direction: "receivable",
            partyId: "party-2",
            obligationAmount: amount("50.00", USD),
          }),
        },
        { receipt },
      ),
    "AllocationPartyMismatchError",
    AllocationError,
  );
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "receipt-allocation-1",
          idempotencyKey: "receipt-allocation-1-key",
          receiptId: receipt.id.value,
          date: "2026-01-16",
          amount: amount("10.00", UYU),
          obligation: makeObligation({
            direction: "receivable",
            obligationAmount: amount("50.00", USD),
          }),
        },
        { receipt },
      ),
    "AllocationReceiptCurrencyMismatchError",
    AllocationError,
  );
  assertDomainError(
    () =>
      new Allocation(
        {
          id: "receipt-allocation-1",
          idempotencyKey: "receipt-allocation-1-key",
          receiptId: "other-receipt",
          date: "2026-01-16",
          amount: amount("10.00", USD),
          obligation: makeObligation({
            direction: "receivable",
            obligationAmount: amount("50.00", USD),
          }),
        },
        { receipt },
      ),
    "AllocationReceiptIdMismatchError",
    AllocationError,
  );
});
