import { PriceSnapshot, ValidityWindow } from "@pazos-dev/billing-core";
import type { ExchangeRate, Money } from "@pazos-dev/money";

import { BillingPostgresError } from "../errors.js";
import {
  asRecord,
  decodeExchangeRate,
  decodeMoney,
  encodeMoney,
  requireDate,
  requireString,
} from "./line-codec.js";

type JsonRecord = Record<string, unknown>;

export function encodePrice(price: PriceSnapshot): JsonRecord {
  return {
    applied: encodeMoney(price.applied),
    sourceAmount: encodeMoney(price.sourceAmount),
    kind: price.kind,
    reference:
      price.reference === null
        ? null
        : {
            source: price.reference.source,
            referenceId: price.reference.referenceId,
            validity:
              price.reference.validity === null
                ? null
                : {
                    validFrom: price.reference.validity.validFrom.toISOString(),
                    validUntil:
                      price.reference.validity.validUntil === null
                        ? null
                        : price.reference.validity.validUntil.toISOString(),
                  },
          },
    override:
      price.override === null
        ? null
        : {
            source: price.override.source,
            referencePrice:
              price.override.referencePrice === null
                ? null
                : encodeMoney(price.override.referencePrice),
            actorId: price.override.actorId,
            reason: price.override.reason,
          },
    conversion:
      price.conversion === null
        ? null
        : {
            exchangeRate: price.conversion.exchangeRate.toJSON(),
            source: price.conversion.source,
            validity: {
              validFrom: price.conversion.validity.validFrom.toISOString(),
              validUntil:
                price.conversion.validity.validUntil === null
                  ? null
                  : price.conversion.validity.validUntil.toISOString(),
            },
          },
  };
}

export function decodePrice(value: unknown): PriceSnapshot {
  const record = asRecord(value, "price");
  const kind = record.kind;
  if (kind !== "reference" && kind !== "manual") {
    throw BillingPostgresError.invalidStoredValue("price.kind", "expected reference or manual");
  }
  const referenceValue = record.reference;
  const reference =
    referenceValue === null || referenceValue === undefined
      ? null
      : decodePriceReference(referenceValue);
  const overrideValue = record.override;
  const override =
    overrideValue === null || overrideValue === undefined
      ? null
      : decodePriceOverride(overrideValue);
  const conversionValue = record.conversion;
  const conversion =
    conversionValue === null || conversionValue === undefined
      ? null
      : decodePriceConversion(conversionValue);
  return new PriceSnapshot({
    applied: decodeMoney(record.applied),
    sourceAmount: decodeMoney(record.sourceAmount),
    kind,
    reference,
    override,
    conversion,
  });
}

function decodePriceReference(value: unknown): {
  readonly source: "list" | "offer";
  readonly referenceId: string | null;
  readonly validity: ValidityWindow | null;
} {
  const record = asRecord(value, "price.reference");
  if (record.source !== "list" && record.source !== "offer") {
    throw BillingPostgresError.invalidStoredValue("price.reference.source", "unsupported source");
  }
  const referenceId =
    record.referenceId === null || record.referenceId === undefined
      ? null
      : requireString(record.referenceId, "price.reference.referenceId");
  return Object.freeze({
    source: record.source,
    referenceId,
    validity: decodeOptionalValidity(record.validity, "price.reference.validity"),
  });
}

function decodePriceOverride(value: unknown): {
  readonly source: string;
  readonly referencePrice: Money | null;
  readonly actorId: string;
  readonly reason: string;
} {
  const record = asRecord(value, "price.override");
  return Object.freeze({
    source: requireString(record.source, "price.override.source"),
    referencePrice:
      record.referencePrice === null || record.referencePrice === undefined
        ? null
        : decodeMoney(record.referencePrice),
    actorId: requireString(record.actorId, "price.override.actorId"),
    reason: requireString(record.reason, "price.override.reason"),
  });
}

function decodePriceConversion(value: unknown): {
  readonly exchangeRate: ExchangeRate;
  readonly source: string;
  readonly validity: ValidityWindow;
} {
  const record = asRecord(value, "price.conversion");
  const exchangeRate = decodeExchangeRate(record.exchangeRate);
  return Object.freeze({
    exchangeRate,
    source: requireString(record.source, "price.conversion.source"),
    validity:
      decodeOptionalValidity(record.validity, "price.conversion.validity") ??
      (() => {
        throw BillingPostgresError.invalidStoredValue(
          "price.conversion.validity",
          "expected a validity window",
        );
      })(),
  });
}

function decodeOptionalValidity(value: unknown, field: string): ValidityWindow | null {
  if (value === null || value === undefined) return null;
  const record = asRecord(value, field);
  const validFrom = requireDate(record.validFrom, `${field}.validFrom`);
  const validUntil =
    record.validUntil === null || record.validUntil === undefined
      ? null
      : requireDate(record.validUntil, `${field}.validUntil`);
  return new ValidityWindow({ validFrom, validUntil });
}
