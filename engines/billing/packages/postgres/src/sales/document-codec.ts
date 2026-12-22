import type { RoundingMode } from "@pazos-dev/money";
import {
  Quote,
  QuoteLine,
  RoundingPolicy,
  type CalculatedLine,
  type CommercialCalculation,
  type CalculationTotals,
  type PriceSnapshot,
  type QuoteDirection,
  type QuoteStatus,
  type SaleStatus,
  type TaxSummarySnapshot,
  type TaxTiming,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { encodeDecimal } from "../persistence/index.js";
import { decodeLine, encodeLine } from "./line-payload.js";
import {
  asArray,
  asRecord,
  decodeCurrency,
  decodeDiscount,
  decodeParty,
  encodeDiscount,
  encodeMoney,
  encodeParty,
  requireDate,
  requireString,
} from "./line-codec.js";

type JsonRecord = Record<string, unknown>;

export function encodePolicy(policy: RoundingPolicy): JsonRecord {
  return { mode: policy.mode, taxTiming: policy.taxTiming };
}

export function decodePolicy(value: unknown): RoundingPolicy {
  const record = asRecord(value, "roundingPolicy");
  if (record.mode !== "HALF_UP" && record.mode !== "HALF_EVEN" && record.mode !== "DOWN") {
    throw BillingPostgresError.invalidStoredValue("roundingPolicy.mode", "unsupported mode");
  }
  if (record.taxTiming !== "per-line" && record.taxTiming !== "per-tax") {
    throw BillingPostgresError.invalidStoredValue("roundingPolicy.taxTiming", "unsupported timing");
  }
  const mode: RoundingMode = record.mode;
  const taxTiming: TaxTiming = record.taxTiming;
  return new RoundingPolicy({ mode, taxTiming });
}

export function decodeDirection(value: unknown): QuoteDirection {
  if (value !== "sale" && value !== "purchase") {
    throw BillingPostgresError.invalidStoredValue("quote.direction", "expected sale or purchase");
  }
  return value;
}

export function decodeQuoteStatus(value: unknown): QuoteStatus {
  if (
    value !== "draft" &&
    value !== "sent" &&
    value !== "accepted" &&
    value !== "rejected" &&
    value !== "expired" &&
    value !== "cancelled"
  ) {
    throw BillingPostgresError.invalidStoredValue("quote.status", "unsupported status");
  }
  return value;
}

export function decodeSaleStatus(value: unknown): SaleStatus {
  if (value !== "draft" && value !== "confirmed" && value !== "closed" && value !== "cancelled") {
    throw BillingPostgresError.invalidStoredValue("sale.status", "unsupported status");
  }
  return value;
}

export function encodeCalculation(calculation: CommercialCalculation): JsonRecord {
  return {
    currency: calculation.currency.toJSON(),
    pricesIncludeTaxes: calculation.pricesIncludeTaxes,
    roundingPolicy: encodePolicy(calculation.roundingPolicy),
    lines: calculation.lines.map(encodeCalculatedLine),
    totals: encodeTotals(calculation.totals),
    taxSummary: calculation.taxSummary.map(encodeTaxSnapshot),
  };
}

export function encodeQuoteSnapshot(quote: Quote): JsonRecord {
  return {
    id: quote.id,
    direction: quote.direction,
    status: quote.status,
    revision: quote.revision,
    counterparty: encodeParty(quote.counterparty),
    currency: quote.currency.toJSON(),
    pricesIncludeTaxes: quote.pricesIncludeTaxes,
    validUntil: quote.validUntil === null ? null : quote.validUntil.toISOString(),
    roundingPolicy: encodePolicy(quote.roundingPolicy),
    globalDiscount: quote.globalDiscount === null ? null : encodeDiscount(quote.globalDiscount),
    lines: quote.lines.map(encodeLine),
    calculation: encodeCalculation(quote.calculation),
  };
}

export function decodeQuoteSnapshot(value: unknown): Quote {
  const record = asRecord(value, "quote");
  const currencyRecord = asRecord(record.currency, "quote.currency");
  const validUntil =
    record.validUntil === null || record.validUntil === undefined
      ? null
      : requireDate(record.validUntil, "quote.validUntil");
  const lines = asArray(record.lines, "quote.lines").map((line) => new QuoteLine(decodeLine(line)));
  return new Quote({
    id: requireString(record.id, "quote.id"),
    direction: decodeDirection(record.direction),
    status: decodeQuoteStatus(record.status),
    revision: requireInteger(record.revision, "quote.revision"),
    counterparty: decodeParty(record.counterparty),
    currency: decodeCurrency(currencyRecord.code, currencyRecord.scale),
    pricesIncludeTaxes: requireBoolean(record.pricesIncludeTaxes, "quote.pricesIncludeTaxes"),
    validUntil,
    roundingPolicy: decodePolicy(record.roundingPolicy),
    globalDiscount:
      record.globalDiscount === null || record.globalDiscount === undefined
        ? null
        : decodeDiscount(record.globalDiscount),
    lines,
  });
}

function encodeCalculatedLine(line: CalculatedLine): JsonRecord {
  return {
    lineId: line.lineId,
    kind: line.kind,
    quantity: encodeDecimal(line.quantity),
    price: encodePrice(line.price),
    gross: encodeMoney(line.gross),
    lineDiscount: encodeMoney(line.lineDiscount),
    lineNet: encodeMoney(line.lineNet),
    globalDiscount: encodeMoney(line.globalDiscount),
    discounted: encodeMoney(line.discounted),
    net: encodeMoney(line.net),
    taxes: line.taxes.map(encodeTaxSnapshot),
    totalTax: encodeMoney(line.totalTax),
    total: encodeMoney(line.total),
  };
}

function encodePrice(price: PriceSnapshot): JsonRecord {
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

function encodeTaxSnapshot(snapshot: TaxSummarySnapshot): JsonRecord {
  return {
    status: snapshot.status,
    taxDefinitionId: snapshot.taxDefinitionId,
    code: snapshot.code,
    name: snapshot.name,
    rate: encodeDecimal(snapshot.rate),
    purchaseTreatment: snapshot.purchaseTreatment,
    base: encodeMoney(snapshot.base),
    amount: encodeMoney(snapshot.amount),
  };
}

function encodeTotals(totals: CalculationTotals): JsonRecord {
  return {
    gross: encodeMoney(totals.gross),
    lineDiscounts: encodeMoney(totals.lineDiscounts),
    lineNet: encodeMoney(totals.lineNet),
    globalDiscount: encodeMoney(totals.globalDiscount),
    discounted: encodeMoney(totals.discounted),
    net: encodeMoney(totals.net),
    taxes: encodeMoney(totals.taxes),
    total: encodeMoney(totals.total),
  };
}

function requireInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw BillingPostgresError.invalidStoredValue(field, "expected an integer");
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw BillingPostgresError.invalidStoredValue(field, "expected a boolean");
  }
  return value;
}

// Reexporta helpers de linea usados por los stores al reconstruir filas.
export {
  asArray,
  asRecord,
  decodeCurrency,
  decodeDiscount,
  decodeMoney,
  decodeParty,
  encodeDiscount,
  encodeMoney,
  encodeParty,
  requireDate,
  requireString,
} from "./line-codec.js";
export { decodeLine, encodeLine } from "./line-payload.js";
