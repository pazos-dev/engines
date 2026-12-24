import type { Decimal } from "@pazos-dev/money";

import type { DomainError } from "../shared/index.js";
import { FulfillmentError } from "./errors.js";
import { FulfillmentRules } from "./rules.js";

export type DeliveryLineKind = "product" | "service" | "manual-service";

export interface DeliveryLotInput {
  readonly lotId: string;
  readonly quantity: Decimal;
}

export interface DeliveryLot {
  readonly lotId: string;
  readonly quantity: Decimal;
}

export interface DeliveryLineInput {
  readonly saleLineId: string;
  readonly quantity: Decimal;
  readonly kind?: DeliveryLineKind | null | undefined;
  readonly warehouseId?: string | null | undefined;
  readonly lots?: readonly DeliveryLotInput[] | undefined;
  readonly unitIds?: readonly string[] | undefined;
}

/** Linea de una entrega: referencia la linea de venta, su clase, almacen, lotes y unidades. */
export class DeliveryLine {
  readonly saleLineId: string;
  readonly quantity: Decimal;
  readonly kind: DeliveryLineKind | null;
  readonly warehouseId: string | null;
  readonly lots: readonly DeliveryLot[] | null;
  readonly unitIds: readonly string[] | null;

  constructor(input: DeliveryLineInput) {
    if (typeof input !== "object" || input === null) {
      throw FulfillmentError.invalidLine("expected an object");
    }
    this.saleLineId = FulfillmentRules.text(input.saleLineId, () =>
      FulfillmentError.invalidLine("saleLineId must be a non-empty string"),
    );
    this.quantity = FulfillmentRules.positiveInteger(input.quantity);
    this.kind = normalizeKind(input.kind);
    this.warehouseId = optionalText(input.warehouseId);
    this.lots = normalizeLots(input.lots, this.quantity);
    if (this.kind === "product" && this.warehouseId === null) {
      throw FulfillmentError.invalidLine("product delivery line requires warehouseId");
    }
    if (this.kind !== null && this.kind !== "product") {
      if (this.warehouseId !== null) {
        throw FulfillmentError.invalidLine("service delivery lines cannot carry warehouseId");
      }
      if (this.lots !== null) {
        throw FulfillmentError.invalidLine("service delivery lines cannot carry lots");
      }
    }
    this.unitIds = FulfillmentRules.unitIds(input.unitIds);
    Object.freeze(this);
  }
}

function normalizeKind(value: unknown): DeliveryLineKind | null {
  if (value === undefined || value === null) return null;
  if (value !== "product" && value !== "service" && value !== "manual-service") {
    throw FulfillmentError.invalidLine(`unsupported delivery line kind ${String(value)}`);
  }
  return value;
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return FulfillmentRules.text(value, () =>
    FulfillmentError.invalidLine("warehouseId must be a non-empty string when present"),
  );
}

export function normalizeLots(
  value: readonly DeliveryLotInput[] | null | undefined,
  lineQuantity: Decimal,
  invalidLots: (detail: string) => DomainError = FulfillmentError.invalidLots,
): readonly DeliveryLot[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length === 0) {
    throw invalidLots("lots must be a non-empty array when present");
  }
  const seen = new Set<string>();
  let total = lineQuantity.subtract(lineQuantity);
  const lots = value.map((entry, index) => {
    if (typeof entry !== "object" || entry === null) {
      throw invalidLots(`lots[${String(index)}] must be an object`);
    }
    const lotId = FulfillmentRules.text(entry.lotId, () =>
      invalidLots(`lots[${String(index)}].lotId must be a non-empty string`),
    );
    if (seen.has(lotId)) {
      throw invalidLots(`duplicate lot ${lotId}`);
    }
    seen.add(lotId);
    const quantity = FulfillmentRules.positiveInteger(entry.quantity, (detail) =>
      invalidLots(`lots[${String(index)}] ${detail}`),
    );
    total = total.add(quantity);
    return Object.freeze({ lotId, quantity });
  });
  if (!total.equals(lineQuantity)) {
    throw invalidLots("explicit lots must sum the delivery line quantity");
  }
  return Object.freeze(lots);
}
