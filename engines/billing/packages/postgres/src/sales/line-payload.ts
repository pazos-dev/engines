import type {
  LineInput,
  PriceConversionInput,
  PriceOverrideInput,
  PurchaseLine,
  QuoteLine,
  SaleLine,
  StockEffectInput,
  TaxApplicationInput,
  UnitPriceInput,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeDecimal, encodeDecimal } from "../persistence/index.js";
import {
  asArray,
  asRecord,
  decodeDiscount,
  decodeExchangeRate,
  decodeMoney,
  decodeValidity,
  encodeDiscount,
  encodeExchangeRate,
  encodeMoney,
  encodeValidity,
  requireString,
} from "./line-codec.js";

type JsonRecord = Record<string, unknown>;

export function encodeLine(line: QuoteLine | SaleLine | PurchaseLine): JsonRecord {
  const price = line.unitPrice;
  let unitPrice: JsonRecord;
  if (price.kind === "reference") {
    if (price.source === null || price.referencePrice === null) {
      throw BillingPostgresError.invalidRow("reference line is missing its source or price");
    }
    unitPrice = {
      kind: "reference",
      source: price.source,
      referencePrice: encodeMoney(price.referencePrice),
      appliedPrice: encodeMoney(price.appliedPrice),
      ...(price.referenceId === null ? {} : { referenceId: price.referenceId }),
      ...(price.validity === null ? {} : { validity: encodeValidity(price.validity) }),
      ...(price.priceOverride === null ? {} : { priceOverride: price.priceOverride }),
      ...(price.conversion === null ? {} : { conversion: encodeConversion(price.conversion) }),
    };
  } else {
    if (price.priceOverride === null) {
      throw BillingPostgresError.invalidRow("manual line is missing its override");
    }
    unitPrice = {
      kind: "manual",
      appliedPrice: encodeMoney(price.appliedPrice),
      priceOverride: price.priceOverride,
      ...(price.referencePrice === null
        ? {}
        : { referencePrice: encodeMoney(price.referencePrice) }),
      ...(price.conversion === null ? {} : { conversion: encodeConversion(price.conversion) }),
    };
  }
  return {
    lineId: line.lineId,
    kind: line.kind,
    quantity: encodeDecimal(line.quantity),
    unitPrice,
    ...(line.sellableId === null ? {} : { sellableId: line.sellableId }),
    ...(line.description === null ? {} : { description: line.description }),
    ...(line.lineDiscount === null ? {} : { lineDiscount: encodeDiscount(line.lineDiscount) }),
    ...(line.taxes.length === 0 ? {} : { taxes: line.taxes.map(encodeTax) }),
    ...(line.stockEffect === null ? {} : { stockEffect: encodeStock(line.stockEffect) }),
    ...(line.warrantyPolicy === null ? {} : { warrantyPolicy: line.warrantyPolicy }),
  };
}

export function decodeLine(value: unknown): LineInput {
  const record = asRecord(value, "line");
  const unitPrice = decodeUnitPrice(record.unitPrice);
  const lineDiscount =
    record.lineDiscount === undefined ? undefined : decodeDiscount(record.lineDiscount);
  const taxes =
    record.taxes === undefined ? undefined : asArray(record.taxes, "line.taxes").map(decodeTax);
  const stockEffect =
    record.stockEffect === undefined ? undefined : decodeStock(record.stockEffect);
  const warrantyPolicy = decodeWarrantyPolicy(record.warrantyPolicy);
  return {
    lineId: requireString(record.lineId, "line.lineId"),
    kind: requireString(record.kind, "line.kind") as LineInput["kind"],
    quantity: decodeDecimal(record.quantity),
    unitPrice,
    ...(typeof record.sellableId === "string" ? { sellableId: record.sellableId } : {}),
    ...(typeof record.description === "string" ? { description: record.description } : {}),
    ...(lineDiscount === undefined ? {} : { lineDiscount }),
    ...(taxes === undefined ? {} : { taxes }),
    ...(stockEffect === undefined ? {} : { stockEffect }),
    ...(warrantyPolicy === undefined ? {} : { warrantyPolicy }),
  };
}

function decodeWarrantyPolicy(value: unknown): LineInput["warrantyPolicy"] {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return value as NonNullable<LineInput["warrantyPolicy"]>;
}

function decodeUnitPrice(value: unknown): UnitPriceInput {
  const record = asRecord(value, "unitPrice");
  const conversion =
    record.conversion === undefined ? undefined : decodeConversion(record.conversion);
  if (record.kind === "reference") {
    if (record.source !== "list" && record.source !== "offer") {
      throw BillingPostgresError.invalidStoredValue("unitPrice.source", "expected list or offer");
    }
    return {
      kind: "reference",
      source: record.source,
      referencePrice: decodeMoney(record.referencePrice),
      appliedPrice: decodeMoney(record.appliedPrice),
      ...(typeof record.referenceId === "string" ? { referenceId: record.referenceId } : {}),
      ...(record.validity === undefined ? {} : { validity: decodeValidity(record.validity) }),
      ...(record.priceOverride === undefined
        ? {}
        : { priceOverride: decodeOverride(record.priceOverride) }),
      ...(conversion === undefined ? {} : { conversion }),
    };
  }
  if (record.kind === "manual") {
    return {
      kind: "manual",
      appliedPrice: decodeMoney(record.appliedPrice),
      priceOverride: decodeOverride(record.priceOverride),
      ...(record.referencePrice === undefined
        ? {}
        : {
            referencePrice:
              record.referencePrice === null ? null : decodeMoney(record.referencePrice),
          }),
      ...(conversion === undefined ? {} : { conversion }),
    };
  }
  throw BillingPostgresError.invalidStoredValue("unitPrice.kind", "expected reference or manual");
}

function decodeOverride(value: unknown): PriceOverrideInput {
  const record = asRecord(value, "priceOverride");
  return {
    actorId: requireString(record.actorId, "priceOverride.actorId"),
    reason: requireString(record.reason, "priceOverride.reason"),
  };
}

function encodeConversion(value: PriceConversionInput): JsonRecord {
  return {
    exchangeRate: encodeExchangeRate(value.exchangeRate),
    source: value.source,
    validity: encodeValidity(value.validity),
  };
}

function decodeConversion(value: unknown): PriceConversionInput {
  const record = asRecord(value, "conversion");
  return {
    exchangeRate: decodeExchangeRate(record.exchangeRate),
    source: requireString(record.source, "conversion.source"),
    validity: decodeValidity(record.validity),
  };
}

export function encodeTax(value: TaxApplicationInput): JsonRecord {
  return {
    status: value.status,
    definition: {
      taxDefinitionId: value.definition.taxDefinitionId,
      code: value.definition.code,
      name: value.definition.name,
      rate: encodeDecimal(value.definition.rate),
      purchaseTreatment: value.definition.purchaseTreatment,
    },
  };
}

export function decodeTax(value: unknown): TaxApplicationInput {
  const record = asRecord(value, "tax");
  const definition = asRecord(record.definition, "tax.definition");
  if (record.status !== "taxed" && record.status !== "exempt" && record.status !== "notSubject") {
    throw BillingPostgresError.invalidStoredValue("tax.status", "unsupported status");
  }
  if (definition.purchaseTreatment !== "credit" && definition.purchaseTreatment !== "cost") {
    throw BillingPostgresError.invalidStoredValue(
      "tax.purchaseTreatment",
      "expected credit or cost",
    );
  }
  return {
    status: record.status,
    definition: {
      taxDefinitionId: requireString(definition.taxDefinitionId, "tax.definition.taxDefinitionId"),
      code: requireString(definition.code, "tax.definition.code"),
      name: requireString(definition.name, "tax.definition.name"),
      rate: decodeDecimal(definition.rate),
      purchaseTreatment: definition.purchaseTreatment,
    },
  };
}

export function encodeStock(value: StockEffectInput): JsonRecord {
  return {
    articleId: value.articleId,
    warehouseId: value.warehouseId,
    ...(value.lotIds === undefined ? {} : { lotIds: [...value.lotIds] }),
  };
}

export function decodeStock(value: unknown): StockEffectInput {
  const record = asRecord(value, "stockEffect");
  return {
    articleId: requireString(record.articleId, "stockEffect.articleId"),
    warehouseId: requireString(record.warehouseId, "stockEffect.warehouseId"),
    ...(record.lotIds === undefined
      ? {}
      : {
          lotIds: asArray(record.lotIds, "stockEffect.lotIds").map((lot) =>
            requireString(lot, "stockEffect.lotId"),
          ),
        }),
  };
}
