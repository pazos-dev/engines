import type { Decimal } from "@pazos-dev/money";

import { normalizeLots, type DeliveryLot, type DeliveryLotInput } from "./delivery-line.js";
import { FulfillmentError } from "./errors.js";
import { FulfillmentRules } from "./rules.js";

export interface ReturnLineInput {
  readonly sourceLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId: string;
  readonly lots?: readonly DeliveryLotInput[] | undefined;
  readonly destination: string;
  readonly unitIds?: readonly string[] | undefined;
}

/** Linea de devolucion fisica: linea de origen, cantidad entera, almacen, lotes y destino. */
export class ReturnLine {
  readonly sourceLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId: string;
  readonly lots: readonly DeliveryLot[] | null;
  readonly destination: string;
  readonly unitIds: readonly string[] | null;

  constructor(input: ReturnLineInput) {
    if (typeof input !== "object" || input === null) {
      throw FulfillmentError.invalidReturnLine("expected an object");
    }
    this.sourceLineId = FulfillmentRules.text(input.sourceLineId, () =>
      FulfillmentError.invalidReturnLine("sourceLineId must be a non-empty string"),
    );
    this.quantity = FulfillmentRules.positiveInteger(
      input.quantity,
      FulfillmentError.invalidReturnQuantity,
    );
    this.warehouseId = FulfillmentRules.text(input.warehouseId, () =>
      FulfillmentError.invalidReturnLine("warehouseId must be a non-empty string"),
    );
    this.lots = normalizeLots(input.lots, this.quantity, FulfillmentError.invalidReturnLots);
    this.destination = FulfillmentRules.text(
      input.destination,
      FulfillmentError.invalidReturnDestination,
    );
    this.unitIds = FulfillmentRules.unitIds(input.unitIds);
    Object.freeze(this);
  }
}
