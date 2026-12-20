import assert from "node:assert/strict";
import { money } from "@pazos-dev/money";
import {
  ApplicationError,
  InMemoryPricingRepository,
  PricingApplicationError,
  PricingCommands,
  PricingQueries,
} from "../../dist/index.js";

export const UYU = money.Currency.create("UYU", 2);
export const USD = money.Currency.create("USD", 2);

export function amount(text = "10.00", currency = UYU) {
  return money.Money.fromDecimal(text, currency);
}

export function instant(text) {
  return new Date(text);
}

export function sequence(prefix = "id") {
  let next = 0;
  return () => {
    next += 1;
    return `${prefix}-${next}`;
  };
}

export function setupPricing({ companyId = "company-a", prefix = "id", config } = {}) {
  const store = new InMemoryPricingRepository({ companyId });
  const commands = new PricingCommands(store, { generateId: sequence(prefix) });
  const queries = new PricingQueries(store, config);
  return { store, commands, queries };
}

export function assertApplicationError(error, name, code) {
  assert.ok(error instanceof ApplicationError, `expected ApplicationError, got ${error?.name}`);
  assert.ok(
    error instanceof PricingApplicationError,
    `expected PricingApplicationError, got ${error?.name}`,
  );
  assert.equal(error.name, name);
  assert.equal(error.code, code);
  return true;
}

export function assertDomainError(error, name, code) {
  assert.ok(error instanceof Error, `expected Error, got ${error?.name}`);
  assert.equal(error.name, name);
  assert.equal(error.code, code);
  return true;
}
