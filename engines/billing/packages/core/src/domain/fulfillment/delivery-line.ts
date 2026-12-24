import type { Decimal } from "@pazos-dev/money";

import type { DomainError } from "../shared/index.js";
import { FulfillmentError } from "./errors.js";
import { FulfillmentRules } from "./rules.js";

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
  readonly warehouseId: string;
  readonly lots?: readonly DeliveryLotInput[] | undefined;
}

/** Linea de una entrega: referencia la linea de venta, su almacen y lotes explicitos opcionales. */
export class DeliveryLine {
  readonly saleLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId: string;
  readonly lots: readonly DeliveryLot[] | null;

  constructor(input: DeliveryLineInput) {
    if (typeof input !== "object" || input === null) {
      throw FulfillmentError.invalidLine("expected an object");
    }
    this.saleLineId = FulfillmentRules.text(input.saleLineId, () =>
      FulfillmentError.invalidLine("saleLineId must be a non-empty string"),
    );
    this.quantity = FulfillmentRules.positiveInteger(input.quantity);
    this.warehouseId = FulfillmentRules.text(input.warehouseId, () =>
      FulfillmentError.invalidLine("warehouseId must be a non-empty string"),
    );
    this.lots = normalizeLots(input.lots, this.quantity);
    Object.freeze(this);
  }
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
