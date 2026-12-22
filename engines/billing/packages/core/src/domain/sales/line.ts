import { Decimal } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";

import type {
  CommercialLineInput,
  CommercialLineKind,
  DiscountInput,
  LinePriceInput,
  PriceConversionInput,
  PriceOverrideTrace,
  StockEffectInput,
  TaxApplicationInput,
} from "../calculation/index.js";
import type { DomainError, ValidityWindow, WarrantyPolicySnapshot } from "../shared/index.js";
import {
  normalizeDiscount,
  normalizeStockEffect,
  normalizeTaxes,
  normalizeUnitPrice,
  normalizeWarrantyPolicyLine,
  optionalText,
  requireText,
} from "./line-normalization.js";

export interface PriceOverrideInput {
  readonly actorId: string;
  readonly reason: string;
}

export type UnitPriceInput =
  | {
      readonly kind: "reference";
      readonly source: "list" | "offer";
      readonly referenceId?: string | undefined;
      readonly validity?: ValidityWindow | undefined;
      readonly referencePrice: Money;
      readonly appliedPrice?: Money | undefined;
      readonly priceOverride?: PriceOverrideInput | undefined;
      readonly conversion?: PriceConversionInput | undefined;
    }
  | {
      readonly kind: "manual";
      readonly appliedPrice: Money;
      readonly referencePrice?: Money | null | undefined;
      readonly priceOverride: PriceOverrideInput;
      readonly conversion?: PriceConversionInput | undefined;
    };

export interface LineInput {
  readonly lineId: string;
  readonly kind: CommercialLineKind;
  readonly sellableId?: string | undefined;
  readonly description?: string | undefined;
  readonly quantity: Decimal;
  readonly unitPrice: UnitPriceInput;
  readonly lineDiscount?: DiscountInput | undefined;
  readonly taxes?: readonly TaxApplicationInput[] | undefined;
  readonly stockEffect?: StockEffectInput | undefined;
  readonly warrantyPolicy?: WarrantyPolicySnapshot | null | undefined;
}

export interface NormalizedUnitPrice {
  readonly kind: "reference" | "manual";
  readonly source: "list" | "offer" | null;
  readonly referenceId: string | null;
  readonly validity: ValidityWindow | null;
  readonly referencePrice: Money | null;
  readonly appliedPrice: Money;
  readonly priceOverride: PriceOverrideInput | null;
  readonly conversion: PriceConversionInput | null;
}

export interface NormalizedLine {
  readonly lineId: string;
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly quantity: Decimal;
  readonly unitPrice: NormalizedUnitPrice;
  readonly lineDiscount: DiscountInput | null;
  readonly taxes: readonly TaxApplicationInput[];
  readonly stockEffect: StockEffectInput | null;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;
}

export interface LineErrorFactory {
  invalidLine(detail: string): DomainError;
  invalidLineId(detail: string): DomainError;
  invalidPriceOverride(detail: string): DomainError;
  priceOverrideRequired(lineId: string): DomainError;
  invalidWarrantyPolicy(detail: string): DomainError;
}

const LINE_KINDS: readonly CommercialLineKind[] = [
  "product",
  "service",
  "manual-service",
  "charge",
];

/** Normaliza y congela las lineas comerciales compartidas por Quote y Sale. */
export function normalizeLine(input: unknown, create: LineErrorFactory): NormalizedLine {
  if (typeof input !== "object" || input === null) {
    throw create.invalidLine("each line must be an object");
  }
  const candidate = input as Partial<LineInput>;
  const lineId = requireText(candidate.lineId, "lineId", create.invalidLineId);
  const kind = candidate.kind;
  if (typeof kind !== "string" || !LINE_KINDS.includes(kind as CommercialLineKind)) {
    throw create.invalidLine(`unsupported kind ${String(kind)}`);
  }
  const sellableId = optionalText(candidate.sellableId, "sellableId", create);
  const description = optionalText(candidate.description, "description", create);
  if ((kind === "product" || kind === "service") && sellableId === null) {
    throw create.invalidLine(`${kind} line requires a sellableId`);
  }
  if ((kind === "manual-service" || kind === "charge") && description === null) {
    throw create.invalidLine(`${kind} line requires a description`);
  }
  if (!(candidate.quantity instanceof Decimal)) {
    throw create.invalidLine("quantity must be a Decimal");
  }
  const unitPrice = normalizeUnitPrice(candidate.unitPrice, lineId, create);
  const lineDiscount = normalizeDiscount(candidate.lineDiscount, create);
  const taxes = normalizeTaxes(candidate.taxes, create);
  const stockEffect = normalizeStockEffect(candidate.stockEffect, kind, create);
  const warrantyPolicy = normalizeWarrantyPolicyLine(candidate.warrantyPolicy, create);

  return Object.freeze({
    lineId,
    kind,
    sellableId,
    description,
    quantity: candidate.quantity,
    unitPrice,
    lineDiscount,
    taxes,
    stockEffect,
    warrantyPolicy,
  });
}

export function lineToInput(line: NormalizedLine): LineInput {
  const price = line.unitPrice;
  const conversion = price.conversion === null ? {} : { conversion: price.conversion };
  let unitPrice: UnitPriceInput;
  if (price.kind === "reference") {
    if (price.source === null || price.referencePrice === null) {
      throw new Error("invariant: reference price needs its source and referencePrice");
    }
    unitPrice = {
      kind: "reference",
      source: price.source,
      referencePrice: price.referencePrice,
      appliedPrice: price.appliedPrice,
      ...(price.referenceId === null ? {} : { referenceId: price.referenceId }),
      ...(price.validity === null ? {} : { validity: price.validity }),
      ...(price.priceOverride === null ? {} : { priceOverride: price.priceOverride }),
      ...conversion,
    };
  } else {
    if (price.priceOverride === null) {
      throw new Error("invariant: manual price needs its override trace");
    }
    unitPrice = {
      kind: "manual",
      appliedPrice: price.appliedPrice,
      priceOverride: price.priceOverride,
      ...(price.referencePrice === null ? {} : { referencePrice: price.referencePrice }),
      ...conversion,
    };
  }
  return {
    lineId: line.lineId,
    kind: line.kind,
    quantity: line.quantity,
    unitPrice,
    ...(line.sellableId === null ? {} : { sellableId: line.sellableId }),
    ...(line.description === null ? {} : { description: line.description }),
    ...(line.lineDiscount === null ? {} : { lineDiscount: line.lineDiscount }),
    ...(line.taxes.length === 0 ? {} : { taxes: line.taxes }),
    ...(line.stockEffect === null ? {} : { stockEffect: line.stockEffect }),
    ...(line.warrantyPolicy === null ? {} : { warrantyPolicy: line.warrantyPolicy }),
  };
}

export function toCalculationLine(line: NormalizedLine): CommercialLineInput {
  const price = line.unitPrice;
  const conversion = price.conversion === null ? {} : { conversion: price.conversion };
  let unitPrice: LinePriceInput;
  if (price.kind === "reference") {
    if (price.source === null) {
      throw new Error("invariant: reference price needs its source");
    }
    const override = overrideTrace(price.priceOverride, price.referencePrice);
    unitPrice = {
      kind: "reference",
      source: price.source,
      amount: price.appliedPrice,
      ...(price.referenceId === null ? {} : { referenceId: price.referenceId }),
      ...(price.validity === null ? {} : { validity: price.validity }),
      override,
      ...conversion,
    };
  } else {
    unitPrice = {
      kind: "manual",
      amount: price.appliedPrice,
      override: requiredOverrideTrace(price.priceOverride, price.referencePrice),
      ...conversion,
    };
  }
  return {
    lineId: line.lineId,
    kind: line.kind,
    quantity: line.quantity,
    unitPrice,
    ...(line.sellableId === null ? {} : { sellableId: line.sellableId }),
    ...(line.description === null ? {} : { description: line.description }),
    ...(line.lineDiscount === null ? {} : { lineDiscount: line.lineDiscount }),
    ...(line.taxes.length === 0 ? {} : { taxes: line.taxes }),
    ...(line.stockEffect === null ? {} : { stockEffect: line.stockEffect }),
  };
}

function overrideTrace(
  override: PriceOverrideInput | null,
  referencePrice: Money | null,
): PriceOverrideTrace | null {
  if (override === null) {
    return null;
  }
  return Object.freeze({
    source: "manual",
    referencePrice,
    actorId: override.actorId,
    reason: override.reason,
  });
}

function requiredOverrideTrace(
  override: PriceOverrideInput | null,
  referencePrice: Money | null,
): PriceOverrideTrace {
  const trace = overrideTrace(override, referencePrice);
  if (trace === null) {
    throw new Error("invariant: manual price needs its override trace");
  }
  return trace;
}
