import test from "node:test";
import assert from "node:assert/strict";

import {
  DomainError,
  IdempotencyError,
  IdempotencyLog,
  PAYMENT_METHODS,
  PAYMENT_STATES,
  PaymentError,
  PaymentId,
  RECEIPT_STATES,
  Receipt,
  ReceiptError,
  ReceiptId,
} from "../../dist/index.js";
import { USD, amount, assertDomainError, makePayment } from "../support/fixtures.mjs";

test("payments: register an immutable movement with party, method, date, money and idempotency key", () => {
  const payment = makePayment({
    accountId: "account-1",
    amount: amount("125.50", USD),
    currency: USD,
    externalReference: "bank-ref-1",
  });

  assert.deepEqual([...PAYMENT_METHODS], ["cash", "transfer", "card", "check", "other"]);
  assert.deepEqual([...PAYMENT_STATES], ["active", "cancelled"]);
  assert.ok(payment.id instanceof PaymentId);
  assert.equal(payment.partyId, "party-1");
  assert.equal(payment.accountId.value, "account-1");
  assert.equal(payment.method, "transfer");
  assert.equal(payment.date, "2026-01-15");
  assert.equal(payment.amount.toDecimal(), "125.50");
  assert.equal(payment.currency.code, "USD");
  assert.equal(payment.externalReference, "bank-ref-1");
  assert.equal(payment.state, "active");
  assert.equal(payment.idempotencyKey, "payment-key-1");
  assert.ok(payment.equals(makePayment({ amount: amount("125.50", USD), currency: USD })));
  assert.ok(Object.isFrozen(payment));
  assert.throws(() => {
    payment.amount = amount("1.00", USD);
  }, TypeError);
});

test("receipts: register an immutable movement with the same catalogue and own identity", () => {
  const receipt = new Receipt({
    id: "receipt-1",
    partyId: "customer-1",
    method: "cash",
    date: "2026-01-16",
    amount: amount("80.00", USD),
    idempotencyKey: "receipt-key-1",
  });

  assert.deepEqual([...RECEIPT_STATES], ["active", "cancelled"]);
  assert.ok(receipt.id instanceof ReceiptId);
  assert.equal(receipt.method, "cash");
  assert.equal(receipt.currency.code, "USD");
  assert.equal(receipt.externalReference, null);
  assert.equal(receipt.state, "active");
  assert.equal(receipt.idempotencyKey, "receipt-key-1");
  assert.ok(
    receipt.equals(
      new Receipt({
        id: "receipt-1",
        partyId: "customer-1",
        method: "cash",
        date: "2026-01-16",
        amount: amount("80.00", USD),
        idempotencyKey: "receipt-key-1",
      }),
    ),
  );
  assert.ok(Object.isFrozen(receipt));
});

test("payments: reject invalid party, method, date, amount, currency and idempotency key", () => {
  assertDomainError(
    () => makePayment({ partyId: " " }),
    "InvalidPaymentPartyIdError",
    PaymentError,
  );
  assertDomainError(
    () => makePayment({ method: "crypto" }),
    "InvalidPaymentMethodError",
    PaymentError,
  );
  assertDomainError(
    () => makePayment({ date: "2026-02-30" }),
    "InvalidPaymentDateError",
    PaymentError,
  );
  assertDomainError(
    () => makePayment({ amount: amount("0.00") }),
    "InvalidPaymentAmountError",
    PaymentError,
  );
  assertDomainError(
    () => makePayment({ amount: amount("-1.00") }),
    "InvalidPaymentAmountError",
    PaymentError,
  );
  assertDomainError(
    () => makePayment({ amount: amount("10.00", USD), currency: makePayment().currency }),
    "PaymentCurrencyMismatchError",
    PaymentError,
  );
  assertDomainError(
    () => makePayment({ externalReference: "" }),
    "InvalidPaymentReferenceError",
    PaymentError,
  );
  assertDomainError(
    () => makePayment({ idempotencyKey: " " }),
    "InvalidPaymentIdempotencyKeyError",
    PaymentError,
  );
  assertDomainError(
    () =>
      new Receipt({
        id: "receipt-1",
        partyId: "party-1",
        method: "cash",
        date: "2026-01-16",
        amount: amount("10.00"),
        idempotencyKey: " ",
      }),
    "InvalidReceiptIdempotencyKeyError",
    ReceiptError,
  );
  assert.ok(new PaymentError("x", "X") instanceof DomainError);
});

test("payments: an unallocated payment is an advance with full availability", () => {
  const payment = makePayment();

  assert.equal(payment.isAdvance(), true);
  assert.equal(payment.isAdvance([], []), true);
  assert.equal(payment.availableAmount().toDecimal(), "100.00");
  assert.equal(payment.isAdvance(), true);
});

test("payments: idempotency replay returns the original payment once and rejects a changed fingerprint", () => {
  const payment = makePayment({ idempotencyKey: "opaque-key-1" });
  const empty = IdempotencyLog.empty();
  let builds = 0;

  const first = empty.resolve({
    operation: "register-payment",
    key: payment.idempotencyKey,
    fingerprint: "fingerprint-a",
    build: () => {
      builds += 1;
      return payment;
    },
  });
  assert.equal(first.replayed, false);
  assert.equal(first.result, payment);
  assert.equal(first.log.entries.length, 1);

  const replay = first.log.resolve({
    operation: "register-payment",
    key: payment.idempotencyKey,
    fingerprint: "fingerprint-a",
    build: () => {
      builds += 1;
      return makePayment({ id: "payment-duplicate" });
    },
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.result, payment);
  assert.equal(replay.log, first.log);
  assert.equal(builds, 1);
  assert.ok(Object.isFrozen(first.log));
  assert.ok(Object.isFrozen(first.log.entries));

  assertDomainError(
    () =>
      first.log.resolve({
        operation: "register-payment",
        key: payment.idempotencyKey,
        fingerprint: "fingerprint-b",
        build: () => makePayment({ id: "payment-conflict" }),
      }),
    "IdempotencyKeyConflictError",
    IdempotencyError,
  );
  assert.equal(builds, 1);
});
