import assert from "node:assert/strict";

import { Decimal, ExchangeRate, money } from "@pazos-dev/money";

export const UYU = money.Currency.create("UYU", 2);
export const USD = money.Currency.create("USD", 2);

export function amount(text, currency = UYU) {
  return money.Money.fromDecimal(text, currency);
}

export function dec(text) {
  return Decimal.fromDecimal(text);
}

export function tax(taxDefinitionId, rate, overrides = {}) {
  return {
    taxDefinitionId,
    code: overrides.code ?? taxDefinitionId.toUpperCase(),
    name: overrides.name ?? taxDefinitionId,
    rate: dec(rate),
    purchaseTreatment: overrides.purchaseTreatment ?? "credit",
  };
}

export function taxed(definition) {
  return { status: "taxed", definition };
}

export function exempt(definition) {
  return { status: "exempt", definition };
}

export function notSubject(definition) {
  return { status: "notSubject", definition };
}

export function referencePrice(price, overrides = {}) {
  return {
    kind: "reference",
    source: overrides.source ?? "list",
    referenceId: overrides.referenceId ?? "list-1",
    amount: price,
    override: overrides.override ?? null,
  };
}

export function serviceLine(price, overrides = {}) {
  return {
    lineId: overrides.lineId,
    kind: "service",
    sellableId: overrides.sellableId ?? "svc-1",
    quantity: overrides.quantity ?? dec("1"),
    unitPrice: overrides.unitPrice ?? referencePrice(price),
    lineDiscount: overrides.lineDiscount,
    taxes: overrides.taxes ?? [],
    stockEffect: overrides.stockEffect,
  };
}

export function lineFor(taxApplication, price = "1.00", overrides = {}) {
  return serviceLine(price, { ...overrides, taxes: [taxApplication] });
}

export function exchangeRate(from, to, factor) {
  return ExchangeRate.create({ from, to, factor: dec(factor) });
}

export function assertDomainError(error, expectedName, ExpectedClass) {
  assert.ok(error instanceof ExpectedClass, `${expectedName}: wrong class ${error?.name}`);
  assert.equal(error.name, expectedName);
  return true;
}

export function productLine(price, overrides = {}) {
  return {
    lineId: overrides.lineId,
    kind: "product",
    sellableId: overrides.sellableId ?? "prod-1",
    quantity: overrides.quantity ?? dec("1"),
    unitPrice: overrides.unitPrice ?? referencePrice(price),
    lineDiscount: overrides.lineDiscount,
    taxes: overrides.taxes ?? [],
    stockEffect: overrides.stockEffect,
  };
}
