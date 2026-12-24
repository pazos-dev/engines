import type { Decimal } from "@pazos-dev/money";

import { normalizeLots, type DeliveryLot, type DeliveryLotInput } from "./delivery-line.js";
import { FulfillmentError } from "./errors.js";
import { FulfillmentRules } from "./rules.js";

export type GoodsReceiptLot = DeliveryLot;
export type GoodsReceiptLotInput = DeliveryLotInput;

export interface GoodsReceiptLineInput {
  readonly purchaseLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId: string;
  readonly lots?: readonly GoodsReceiptLotInput[] | undefined;
  readonly unitIds?: readonly string[] | undefined;
}

/** Linea de una recepcion: referencia la linea de compra, su almacen, lotes y unidades opcionales. */
export class GoodsReceiptLine {
  readonly purchaseLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId: string;
  readonly lots: readonly GoodsReceiptLot[] | null;
  readonly unitIds: readonly string[] | null;

  constructor(input: GoodsReceiptLineInput) {
    if (typeof input !== "object" || input === null) {
      throw FulfillmentError.invalidGoodsReceiptLine("expected an object");
    }
    this.purchaseLineId = FulfillmentRules.text(input.purchaseLineId, () =>
      FulfillmentError.invalidGoodsReceiptLine("purchaseLineId must be a non-empty string"),
    );
    this.quantity = FulfillmentRules.positiveInteger(input.quantity, (detail) =>
      FulfillmentError.invalidGoodsReceiptQuantity(detail),
    );
    this.warehouseId = FulfillmentRules.text(input.warehouseId, () =>
      FulfillmentError.invalidGoodsReceiptLine("warehouseId must be a non-empty string"),
    );
    this.lots = normalizeLots(input.lots, this.quantity, FulfillmentError.invalidGoodsReceiptLots);
    this.unitIds = FulfillmentRules.unitIds(input.unitIds);
    Object.freeze(this);
  }
}
