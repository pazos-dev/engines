import assert from "node:assert/strict";

import { Currency, Decimal, ExchangeRate, Money } from "@pazos-dev/money";

import { DomainError, ObligationSnapshot, Payment, Receipt } from "../../dist/index.js";

export const USD = Currency.create("USD", 2);
export const UYU = Currency.create("UYU", 2);

export function amount(text, currency = UYU) {
  return Money.fromDecimal(text, currency);
}

export function rate(from, to, factor) {
  return ExchangeRate.create({ from, to, factor: Decimal.fromDecimal(factor) });
}

export function makePayment(overrides = {}) {
  return new Payment({
    id: "payment-1",
    partyId: "party-1",
    method: "transfer",
    date: "2026-01-15",
    amount: amount("100.00"),
    idempotencyKey: "payment-key-1",
    ...overrides,
  });
}

export function makeReceipt(overrides = {}) {
  return new Receipt({
    id: "receipt-1",
    partyId: "party-1",
    method: "transfer",
    date: "2026-01-15",
    amount: amount("100.00"),
    idempotencyKey: "receipt-key-1",
    ...overrides,
  });
}

export function makeObligation(overrides = {}) {
  return new ObligationSnapshot({
    id: "obligation-1",
    partyId: "party-1",
    direction: "payable",
    documentId: "invoice-1",
    dueDate: "2026-02-01",
    obligationAmount: amount("100.00"),
    ...overrides,
  });
}

export function assertDomainError(fn, name, ErrorClass = DomainError) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof DomainError, `expected DomainError, got ${error?.name}`);
    assert.ok(error instanceof ErrorClass, `expected ${ErrorClass.name}, got ${error?.name}`);
    assert.equal(error.name, name);
    return true;
  });
}
