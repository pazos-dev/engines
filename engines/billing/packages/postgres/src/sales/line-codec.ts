import { Currency, Decimal, ExchangeRate, Money } from "@pazos-dev/money";
import { PartySnapshot, type DiscountInput, ValidityWindow } from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeDecimal, encodeDecimal } from "../persistence/index.js";

type JsonRecord = Record<string, unknown>;

export function encodeMoney(value: Money): MoneyJSONShape {
  return value.toJSON();
}

export function decodeMoney(value: unknown): Money {
  try {
    return Money.fromJSON(value);
  } catch (error) {
    throw BillingPostgresError.invalidStoredValue(
      "money",
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function decodeCurrency(code: unknown, scale: unknown): Currency {
  if (typeof code !== "string" || typeof scale !== "number") {
    throw BillingPostgresError.invalidStoredValue("currency", "expected code and scale");
  }
  try {
    return Currency.create(code, scale);
  } catch (error) {
    throw BillingPostgresError.invalidStoredValue(
      "currency",
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function encodeParty(party: PartySnapshot): JsonRecord {
  return {
    partyId: party.partyId,
    name: party.name,
    taxId: party.taxId,
    taxCondition: party.taxCondition,
    address: party.address,
  };
}

export function decodeParty(value: unknown): PartySnapshot {
  const record = asRecord(value, "counterparty");
  return new PartySnapshot({
    partyId: requireString(record.partyId, "counterparty.partyId"),
    name: requireString(record.name, "counterparty.name"),
    taxId: optionalString(record.taxId, "counterparty.taxId"),
    taxCondition: optionalString(record.taxCondition, "counterparty.taxCondition"),
    address: optionalString(record.address, "counterparty.address"),
  });
}

export function encodeValidity(value: ValidityWindow): JsonRecord {
  return {
    validFrom: value.validFrom.toISOString(),
    validUntil: value.validUntil === null ? null : value.validUntil.toISOString(),
  };
}

export function decodeValidity(value: unknown): ValidityWindow {
  const record = asRecord(value, "validity");
  return new ValidityWindow({
    validFrom: requireDate(record.validFrom, "validity.validFrom"),
    validUntil:
      record.validUntil === null || record.validUntil === undefined
        ? null
        : requireDate(record.validUntil, "validity.validUntil"),
  });
}

export function encodeExchangeRate(rate: ExchangeRate): JsonRecord {
  return { from: rate.from.toJSON(), to: rate.to.toJSON(), factor: rate.factor.toDecimal() };
}

export function decodeExchangeRate(value: unknown): ExchangeRate {
  const record = asRecord(value, "exchangeRate");
  const from = asRecord(record.from, "exchangeRate.from");
  const to = asRecord(record.to, "exchangeRate.to");
  if (typeof record.factor !== "string") {
    throw BillingPostgresError.invalidStoredValue(
      "exchangeRate.factor",
      "expected a decimal string",
    );
  }
  return ExchangeRate.create({
    from: Currency.fromJSON(from),
    to: Currency.fromJSON(to),
    factor: Decimal.fromDecimal(record.factor),
  });
}

export function encodeDiscount(value: DiscountInput): JsonRecord {
  if (value.kind === "amount") {
    return { kind: "amount", amount: encodeMoney(value.amount) };
  }
  return { kind: "rate", rate: encodeDecimal(value.rate) };
}

export function decodeDiscount(value: unknown): DiscountInput {
  const record = asRecord(value, "discount");
  if (record.kind === "amount") {
    return { kind: "amount", amount: decodeMoney(record.amount) };
  }
  if (record.kind === "rate") {
    return { kind: "rate", rate: decodeDecimal(record.rate) };
  }
  throw BillingPostgresError.invalidStoredValue("discount", "unsupported kind");
}

export function asRecord(value: unknown, field: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw BillingPostgresError.invalidStoredValue(field, "expected an object");
  }
  return value as JsonRecord;
}

export function asArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw BillingPostgresError.invalidStoredValue(field, "expected an array");
  }
  return value;
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw BillingPostgresError.invalidStoredValue(field, "expected a string");
  }
  return value;
}

function optionalString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return requireString(value, field);
}

export function requireDate(value: unknown, field: string): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(value.getTime());
  }
  if (typeof value !== "string") {
    throw BillingPostgresError.invalidStoredValue(field, "expected an ISO date string or Date");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw BillingPostgresError.invalidStoredValue(field, "invalid ISO date");
  }
  return parsed;
}

interface MoneyJSONShape {
  readonly minorUnits: string;
  readonly currency: { readonly code: string; readonly scale: number };
}
